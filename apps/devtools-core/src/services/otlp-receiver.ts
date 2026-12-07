import { pool, requireDb } from '../db/connection.js';
import { TraceRepository, type StoredTraceSummary } from '../db/repositories/trace-repository.js';
import { redactSpanAttributes, redactHeaders, redactBody } from './redactor.js';
import { wsHandler } from '../ws/handler.js';
import { recordObservedEndpoints } from './discovery.js';

// Trace/span ids reach us in three encodings and must all land as hex:
//  - OTLP/JSON (what the Collector sends with encoding: json) uses HEX already
//  - protobuf decoded via toObject({ bytes: String }) yields base64
//  - a raw Buffer when decoded straight from the wire
// A hex id is exactly 32 chars (16-byte trace) or 16 chars (8-byte span); base64
// of those is 24/12 chars and padded, so length + charset is an unambiguous test.
function toHex(input: string | Buffer): string {
  if (!input) return '';
  if (Buffer.isBuffer(input)) return input.toString('hex');
  if ((input.length === 32 || input.length === 16) && /^[0-9a-f]+$/i.test(input)) {
    return input.toLowerCase();
  }
  return Buffer.from(input, 'base64').toString('hex');
}

// Nanosecond timestamps exceed Number.MAX_SAFE_INTEGER, so parsing them as a
// float loses precision and skews span durations by up to a millisecond.
// BigInt division keeps the value exact before it is narrowed to millis.
function nanosToMillis(nano: unknown): number {
  if (nano === null || nano === undefined || nano === '') return 0;
  try {
    return Number(BigInt(typeof nano === 'number' ? Math.trunc(nano) : String(nano)) / 1000000n);
  } catch {
    return 0;
  }
}

// db.system values that represent caches rather than durable stores.
const CACHE_DB_SYSTEMS = new Set(['redis', 'memcached', 'valkey', 'hazelcast']);

export class OtlpReceiver {
  async processOtlpTraces(payload: any) {
    if (!payload?.resourceSpans) return;

    const tracesMap = new Map<string, any>();
    const allSpans: any[] = [];
    const allLogs: any[] = [];
    const serviceNames = new Set<string>();
    const rootServices = new Set<string>();
    const observedEndpoints: Array<{ serviceName: string; method: string; path: string }> = [];
    const dependencies = new Map<string, { source: string, target: string, type: string, targetKind: string }>();

    for (const rs of payload.resourceSpans) {
      const resourceAttrs = rs.resource?.attributes || [];
      const serviceNameAttr = resourceAttrs.find((a: any) => a.key === 'service.name');
      const serviceName = serviceNameAttr?.value?.stringValue || 'unknown';
      serviceNames.add(serviceName);

      for (const ss of rs.scopeSpans || []) {
        for (const s of ss.spans || []) {
          const traceId = toHex(s.traceId);
          const spanId = toHex(s.spanId);
          const parentSpanId = s.parentSpanId ? toHex(s.parentSpanId) : null;
          if (!parentSpanId) rootServices.add(serviceName);
          
          const startTimeMs = nanosToMillis(s.startTimeUnixNano);
          const endTimeMs = nanosToMillis(s.endTimeUnixNano);
          const attributes: any = {};
          for (const attr of s.attributes || []) {
            attributes[attr.key] = attr.value?.stringValue ?? attr.value?.intValue ?? attr.value?.boolValue;
          }

          let spanType = 'internal';
          if (s.kind === 2) spanType = 'server';
          else if (s.kind === 3) spanType = 'client';
          else if (s.kind === 4) spanType = 'producer';
          else if (s.kind === 5) spanType = 'consumer';

          const status = s.status?.code === 2 ? 'error' : 'ok';
          // Support both new (http.request.method) and old (http.method) semconv
          const httpStatus = Number(attributes['http.response.status_code'] ?? attributes['http.status_code']);
          const statusCode = Number.isInteger(httpStatus) && httpStatus >= 100 && httpStatus <= 599 ? httpStatus : null;
          const method = attributes['http.request.method'] || attributes['http.method'];
          const path = attributes['url.path'] || attributes['http.target'] || attributes['http.route'];

          // Using the product is enough to teach the platform its API surface.
          // Prefer the templated route so /orders/123 and /orders/456 collapse into one.
          const routeTemplate = attributes['http.route'] || path;
          if (spanType === 'server' && method && routeTemplate) {
            observedEndpoints.push({ serviceName, method: String(method), path: String(routeTemplate) });
          }

          const redactedAttrs = redactSpanAttributes(attributes);

          allSpans.push({
            id: spanId,
            trace_id: traceId,
            parent_span_id: parentSpanId,
            service_name: serviceName,
            operation_name: s.name,
            span_type: spanType,
            start_time: startTimeMs,
            end_time: endTimeMs,
            status,
            status_message: s.status?.message || null,
            attributes: redactedAttrs,
            depth: 0, // Computed later
            order: 0  // Computed later
          });

          const summaryPriority = !parentSpanId ? 2 : spanType === 'server' ? 1 : 0;
          const trace = tracesMap.get(traceId) ?? {
            id: traceId,
            start_time: startTimeMs,
            end_time: endTimeMs,
            status: 'ok',
            services: new Set<string>(),
            summary_priority: -1
          };
          trace.start_time = Math.min(trace.start_time, startTimeMs);
          trace.end_time = Math.max(trace.end_time, endTimeMs);
          trace.services.add(serviceName);
          if (status === 'error') trace.status = 'error';
          if (summaryPriority > trace.summary_priority) {
            Object.assign(trace, {
              summary_priority: summaryPriority,
              name: s.name,
              root_service: serviceName,
              method,
              path,
              status_code: statusCode,
              request_headers: redactHeaders(attributes['custom.http.request.headers']),
              request_body: redactBody(attributes['custom.http.request.body']),
              response_headers: redactHeaders(attributes['custom.http.response.headers']),
              response_body: redactBody(attributes['custom.http.response.body']),
              response_size: 0
            });
          }
          tracesMap.set(traceId, trace);

          let peerTarget = attributes['server.address'] || attributes['net.peer.name'];

          if (spanType === 'client') {
            // Fallbacks if network address isn't provided by the specific instrumentation
            if (!peerTarget) {
              if (attributes['db.system']) {
                peerTarget = attributes['db.name'] ? `${attributes['db.system']}:${attributes['db.name']}` : attributes['db.system'];
              } else if (attributes['messaging.system']) {
                peerTarget = attributes['messaging.system'];
              } else {
                peerTarget = 'external-service';
              }
            }

            // Prefer bare service names (net.peer.name = 'auth-service') over host:port
            // ('auth-service:3001') so targets always match entries in the services table.
            const dbSystem = attributes['db.system'];
            const messagingSystem = attributes['messaging.system'];
            // Kind comes from the semantic attributes the caller emitted, never from the name.
            const targetKind = dbSystem
              ? (CACHE_DB_SYSTEMS.has(String(dbSystem).toLowerCase()) ? 'cache' : 'database')
              : messagingSystem ? 'queue' : 'http';
            const depType = String(dbSystem || messagingSystem || 'http');
            const depKey = `${serviceName}->${peerTarget}`;
            if (!dependencies.has(depKey)) {
              dependencies.set(depKey, { source: serviceName, target: peerTarget, type: depType, targetKind });
            }
          }

          for (const event of s.events || []) {
            if (event.name === 'log' || event.name === 'exception') {
               const logAttrs: any = {};
               for (const attr of event.attributes || []) {
                 logAttrs[attr.key] = attr.value?.stringValue ?? attr.value?.intValue ?? attr.value?.boolValue;
               }
               const logTimeMs = nanosToMillis(event.timeUnixNano);
               allLogs.push({
                 trace_id: traceId,
                 span_id: spanId,
                 service_name: serviceName,
                 level: logAttrs['level'] || (event.name === 'exception' ? 'error' : 'info'),
                 message: logAttrs['message'] || event.name,
                 attributes: redactSpanAttributes(logAttrs),
                 timestamp: logTimeMs
               });
            }
          }
        }
      }
    }

    if (tracesMap.size === 0) return;
    requireDb();

    // Register ALL services (including dependency targets) BEFORE inserting traces/spans,
    // otherwise service_dependencies FK constraints can fail and drop the whole batch.
    // A service that emits a root span is the entry point; one we only ever see as a
    // call target and never as an instrumented resource is external to the system.
    const serviceKinds = new Map<string, string>();
    for (const name of serviceNames) {
      serviceKinds.set(name, rootServices.has(name) ? 'gateway' : 'service');
    }
    for (const dep of dependencies.values()) {
      if (!serviceKinds.has(dep.target)) {
        serviceKinds.set(dep.target, dep.targetKind === 'http' ? 'external' : dep.targetKind);
      }
    }
    const client = await pool.connect();
    const repo = new TraceRepository(client);
    const summaries: StoredTraceSummary[] = [];
    try {
      await client.query('BEGIN');
      // Acquire overlapping locks in a consistent order across concurrent exports.
      await repo.upsertServices([...serviceKinds.keys()].sort().map(name => ({ name, kind: serviceKinds.get(name) })));
      for (const id of [...tracesMap.keys()].sort()) {
        const trace = tracesMap.get(id);
        summaries.push(await repo.insertTrace({ ...trace, services: [...trace.services] }));
      }
      await repo.insertSpans(allSpans);
      await repo.insertLogEvents(allLogs);
      await repo.upsertDependencies([...dependencies.keys()].sort().map(key => dependencies.get(key)!));
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }

    await recordObservedEndpoints(observedEndpoints);
    for (const summary of summaries) wsHandler.broadcastNewRequest(summary);
  }
}
