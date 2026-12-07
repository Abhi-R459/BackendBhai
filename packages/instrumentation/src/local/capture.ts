import { randomUUID } from 'node:crypto';
import { subscribe, unsubscribe } from 'node:diagnostics_channel';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { performance } from 'node:perf_hooks';
import type { RequestObservation } from './types';

const requestStartChannel = 'http.server.request.start';

export function captureRequests(
  publish: (observation: RequestObservation) => void,
  service: string,
  ignoredPort?: () => number | undefined
) {
  const onRequest = (message: unknown) => {
    const { request, response } = message as { request: IncomingMessage; response: ServerResponse };
    if (ignoredPort && request.socket.localPort === ignoredPort()) return;

    const started = performance.now();
    const target = request.url || '/';
    let path = target.split(/[?#]/, 1)[0];
    if (/^https?:\/\//i.test(target)) {
      try { path = new URL(target).pathname; } catch { path = '/'; }
    }
    const observation: RequestObservation = {
      id: randomUUID(),
      service: service.slice(0, 128),
      method: (request.method || 'UNKNOWN').slice(0, 20),
      path: path.slice(0, 1024),
      startedAt: Date.now(),
      state: 'pending',
      statusCode: null,
      durationMs: null,
    };

    const finish = () => {
      response.off('finish', finish);
      response.off('close', finish);
      publish({
        ...observation,
        state: response.writableFinished ? 'completed' : 'aborted',
        statusCode: response.headersSent ? response.statusCode : null,
        durationMs: Math.round((performance.now() - started) * 10) / 10,
      });
    };

    response.once('finish', finish);
    response.once('close', finish);
    publish(observation);
  };

  subscribe(requestStartChannel, onRequest);
  return () => unsubscribe(requestStartChannel, onRequest);
}
