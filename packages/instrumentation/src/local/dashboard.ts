import type { RecordedRequest, RequestObservation } from './types';

function hasError(request: RequestObservation) {
  return request.state === 'aborted' || (request.statusCode ?? 0) >= 400;
}

function operation(request: RequestObservation) {
  return request.method + ' ' + request.path;
}

function metrics(entries: RequestObservation[]) {
  const durations = entries.flatMap(entry => entry.durationMs ?? []).sort((a, b) => a - b);
  return {
    errorCount: entries.filter(hasError).length,
    avgDurationMs: durations.length ? Math.round(durations.reduce((sum, duration) => sum + duration, 0) / durations.length) : 0,
    p95DurationMs: Math.round(durations[Math.ceil(durations.length * 0.95) - 1] ?? 0),
  };
}

export function requestSummary(request: RecordedRequest, index: ReturnType<typeof indexRequests>) {
  const root = index.name(request);
  return {
    traceId: request.id,
    method: request.method,
    path: request.path,
    rootService: root,
    services: [...new Set([root, ...request.calls.map(call => index.name(index.receiver(call) ?? call))])],
    timestamp: new Date(request.startedAt).toISOString(),
    statusCode: request.statusCode,
    durationMs: request.durationMs,
    state: request.state,
    callCount: request.calls.length,
    hasError: hasError(request) || request.calls.some(hasError),
  };
}

export function indexRequests(requests: RecordedRequest[]) {
  const exchanges = new Map<string, RecordedRequest>();
  const ports = new Map<string, Set<number>>();
  for (const request of requests) {
    if (request.exchange) exchanges.set(request.exchange, request);
    if (!request.port) continue;
    const seen = ports.get(request.service) ?? new Set<number>();
    seen.add(request.port);
    ports.set(request.service, seen);
  }
  function serviceName(request: RequestObservation) {
    return request.port && (ports.get(request.service)?.size ?? 0) > 1
      ? request.service + ':' + request.port : request.service;
  }
  function receiver(call: RequestObservation) {
    const match = call.exchange && exchanges.get(call.exchange);
    if (match && match.method === call.method && match.path === call.path) return match;
  }
  // Keep same-server HTTP calls visible, e.g. /checkout calling /stock
  // on the very same port. Only split endpoints with a matched caller.
  const localEndpoints = new Set<string>();
  for (const request of requests) {
    for (const call of request.calls) {
      const child = receiver(call);
      if (child && serviceName(child) === serviceName(request)) localEndpoints.add(child.id);
    }
  }
  function name(request: RequestObservation) {
    const service = serviceName(request);
    return localEndpoints.has(request.id) ? service + ' ' + operation(request) : service;
  }
  return { name, receiver, localEndpoints };
}

export function requestPath(request: RecordedRequest, requests: RecordedRequest[]) {
  const { name, receiver } = indexRequests(requests);
  const visited = new Set<string>();
  const steps = new Map<string, RequestObservation[]>();
  const calls = new Map<string, {
    callerOperation: string; target: string; operation: string; durationMs: number | null;
    statusCode: number | null; status: 'error' | 'ok';
  }[]>();
  function addStep(item: RequestObservation) {
    const key = name(item);
    const entries = steps.get(key) ?? [];
    entries.push(item);
    steps.set(key, entries);
  }
  function visit(item: RecordedRequest) {
    if (visited.has(item.id)) return;
    visited.add(item.id);
    addStep(item);
    const source = name(item);
    const outgoing = calls.get(source) ?? [];
    calls.set(source, outgoing);
    for (const call of [...item.calls].sort((a, b) => a.startedAt - b.startedAt)) {
      const downstream = receiver(call);
      outgoing.push({
        callerOperation: operation(item), target: name(downstream ?? call), operation: operation(call),
        durationMs: call.durationMs, statusCode: call.statusCode, status: hasError(call) ? 'error' : 'ok',
      });
      if (downstream) visit(downstream);
      else addStep(call);
    }
  }
  visit(request);
  return {
    traceId: request.id,
    path: [...steps].map(([serviceName, entries], order) => {
      const errorCount = entries.filter(hasError).length;
      const start = entries.reduce((min, entry) => Math.min(min, entry.startedAt), Infinity);
      const end = entries.reduce((max, entry) => Math.max(max, entry.startedAt + (entry.durationMs ?? 0)), 0);
      return {
        serviceName,
        representativeOperation: operation(entries[0]),
        spanCount: entries.length,
        errorCount,
        totalDurationMs: entries.length === 1 ? entries[0].durationMs : Math.round(end - start),
        selfTimeMs: null,
        status: errorCount ? 'error' : 'ok',
        order,
        calls: calls.get(serviceName) ?? [],
      };
    }),
  };
}

export function requestTopology(requests: RecordedRequest[]) {
  const { name, receiver, localEndpoints } = indexRequests(requests);
  const services = new Map<string, RecordedRequest[]>();
  const links = new Map<string, { source: string; target: string; calls: RequestObservation[] }>();
  const targets = new Set<string>();
  for (const request of requests) {
    const source = name(request);
    const entries = services.get(source) ?? [];
    entries.push(request);
    services.set(source, entries);
    for (const call of request.calls) {
      const target = name(receiver(call) ?? call);
      if (source === target) continue;
      targets.add(target);
      if (!services.has(target)) services.set(target, []);
      const key = JSON.stringify([source, target]);
      const link = links.get(key) ?? { source, target, calls: [] };
      link.calls.push(call);
      links.set(key, link);
    }
  }

  return {
    nodes: [...services].map(([id, entries]) => ({
      id,
      label: entries.length && localEndpoints.has(entries[0].id) ? operation(entries[0]) : id,
      kind: entries.length === 0 ? 'external' : targets.has(id) ? 'service' : 'gateway',
      spanCount: entries.filter(entry => entry.durationMs !== null).length,
      ...metrics(entries),
    })),
    edges: [...links.values()].map(({ source, target, calls }) => ({
      source, target, requestCount: calls.length, ...metrics(calls),
    })),
  };
}
