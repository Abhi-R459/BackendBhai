import type { RequestObservation } from './types';

function hasError(request: RequestObservation) {
  return request.state === 'aborted' || (request.statusCode ?? 0) >= 400;
}

export function requestSummary(request: RequestObservation) {
  return {
    traceId: request.id,
    method: request.method,
    path: request.path,
    rootService: request.service,
    services: [request.service],
    timestamp: new Date(request.startedAt).toISOString(),
    statusCode: request.statusCode,
    durationMs: request.durationMs,
    state: request.state,
    hasError: hasError(request),
  };
}

export function requestPath(request: RequestObservation) {
  return {
    traceId: request.id,
    path: [{
      serviceName: request.service,
      representativeOperation: `${request.method} ${request.path}`,
      spanCount: 1,
      errorCount: hasError(request) ? 1 : 0,
      totalDurationMs: request.durationMs,
      selfTimeMs: null,
      status: hasError(request) ? 'error' : 'ok',
      order: 0,
    }],
  };
}

export function requestTopology(requests: RequestObservation[]) {
  const services = new Map<string, RequestObservation[]>();
  for (const request of requests) {
    const entries = services.get(request.service) ?? [];
    entries.push(request);
    services.set(request.service, entries);
  }

  return {
    nodes: [...services].map(([service, entries]) => {
      const durations = entries.flatMap(entry => entry.durationMs ?? []).sort((a, b) => a - b);
      return {
        id: service,
        label: service,
        kind: 'gateway',
        spanCount: durations.length,
        errorCount: entries.filter(hasError).length,
        avgDurationMs: durations.length ? Math.round(durations.reduce((sum, duration) => sum + duration, 0) / durations.length) : 0,
        p95DurationMs: Math.round(durations[Math.ceil(durations.length * 0.95) - 1] ?? 0),
      };
    }),
    edges: [],
  };
}
