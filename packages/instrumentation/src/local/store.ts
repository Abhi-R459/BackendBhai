import type { RecordedRequest, RequestObservation } from './types';

export function parseObservation(value: unknown): RequestObservation | undefined {
  if (!value || typeof value !== 'object') return;
  const { id, service, method, path, startedAt, state, statusCode, durationMs } = value as Record<string, unknown>;
  const { parentId, exchange, port } = value as Record<string, unknown>;
  if (parentId !== undefined && (typeof parentId !== 'string' || !/^[\da-f-]{36}$/.test(parentId) || state === 'pending')) return;
  if (exchange !== undefined && (typeof exchange !== 'string' || !/^\d{1,5}:\d{1,5}:\d{1,12}$/.test(exchange))) return;
  if (port !== undefined && (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535)) return;
  if (typeof id !== 'string' || !/^[\da-f-]{36}$/.test(id)) return;
  if (typeof service !== 'string' || service.length > 128) return;
  if (typeof method !== 'string' || method.length > 20) return;
  if (typeof path !== 'string' || path.length > 1024) return;
  if (typeof startedAt !== 'number' || !Number.isSafeInteger(startedAt) || startedAt < 0 || startedAt > 8.64e15) return;
  if (state !== 'pending' && state !== 'completed' && state !== 'aborted') return;
  if (statusCode !== null && (typeof statusCode !== 'number' || !Number.isInteger(statusCode) || statusCode < 100 || statusCode > 999)) return;
  if (durationMs !== null && (typeof durationMs !== 'number' || !Number.isFinite(durationMs) || durationMs < 0)) return;
  if (state === 'pending' ? statusCode !== null || durationMs !== null : durationMs === null) return;

  return { id, service, method, path: path.split(/[?#]/, 1)[0], startedAt, state, statusCode, durationMs, parentId, exchange, port };
}

export class RequestStore {
  private readonly requests = new Map<string, RecordedRequest>();

  constructor(private readonly limit = 500) {}

  accept(request: RequestObservation): RecordedRequest | undefined {
    if (request.parentId) {
      const parent = this.requests.get(request.parentId);
      if (!parent || parent.calls.length >= 256 || parent.calls.some(call => call.id === request.id)) return;
      parent.calls.push(request);
      return parent;
    }
    const previous = this.requests.get(request.id);
    if (previous && (previous.state !== 'pending' || request.state === 'pending')) return;
    if (!previous && request.state !== 'pending') return;

    const recorded = { ...request, calls: previous?.calls ?? [] };
    this.requests.set(request.id, recorded);
    if (this.requests.size > this.limit) this.requests.delete(this.requests.keys().next().value!);
    return recorded;
  }

  snapshot(): RecordedRequest[] {
    return [...this.requests.values()].reverse();
  }

  get(id: string): RecordedRequest | undefined {
    return this.requests.get(id);
  }
}
