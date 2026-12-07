import type { RequestObservation } from './types';

export function parseObservation(value: unknown): RequestObservation | undefined {
  if (!value || typeof value !== 'object') return;
  const { id, service, method, path, startedAt, state, statusCode, durationMs } = value as Record<string, unknown>;
  if (typeof id !== 'string' || !/^[\da-f-]{36}$/.test(id)) return;
  if (typeof service !== 'string' || service.length > 128) return;
  if (typeof method !== 'string' || method.length > 20) return;
  if (typeof path !== 'string' || path.length > 1024) return;
  if (typeof startedAt !== 'number' || !Number.isSafeInteger(startedAt) || startedAt < 0 || startedAt > 8.64e15) return;
  if (state !== 'pending' && state !== 'completed' && state !== 'aborted') return;
  if (statusCode !== null && (typeof statusCode !== 'number' || !Number.isInteger(statusCode) || statusCode < 100 || statusCode > 999)) return;
  if (durationMs !== null && (typeof durationMs !== 'number' || !Number.isFinite(durationMs) || durationMs < 0)) return;
  if (state === 'pending' ? statusCode !== null || durationMs !== null : durationMs === null) return;

  return { id, service, method, path: path.split(/[?#]/, 1)[0], startedAt, state, statusCode, durationMs };
}

export class RequestStore {
  private readonly requests = new Map<string, RequestObservation>();

  constructor(private readonly limit = 500) {}

  accept(request: RequestObservation): boolean {
    const previous = this.requests.get(request.id);
    if (previous && (previous.state !== 'pending' || request.state === 'pending')) return false;
    if (!previous && request.state !== 'pending') return false;

    this.requests.set(request.id, request);
    if (this.requests.size > this.limit) this.requests.delete(this.requests.keys().next().value!);
    return true;
  }

  snapshot(): RequestObservation[] {
    return [...this.requests.values()].reverse();
  }

  get(id: string): RequestObservation | undefined {
    return this.requests.get(id);
  }
}
