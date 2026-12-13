import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { subscribe, unsubscribe } from 'node:diagnostics_channel';
import type { ClientRequest, IncomingMessage, ServerResponse } from 'node:http';
import type { Socket } from 'node:net';
import { performance } from 'node:perf_hooks';
import type { RequestObservation } from './types';

function pathOnly(target: string) {
  if (/^https?:\/\//i.test(target)) {
    try { return new URL(target).pathname.slice(0, 1024); } catch { return '/'; }
  }
  return target.split(/[?#]/, 1)[0].slice(0, 1024);
}

export function captureRequests(
  publish: (observation: RequestObservation) => void,
  service: string,
  ignoredPort?: () => number | undefined
) {
  const context = new AsyncLocalStorage<string>();
  const sequences = new WeakMap<Socket, number>();
  // Match keep-alive requests on the same local TCP connection without
  // injecting headers into application requests.
  function exchange(socket: Socket | null, incoming: boolean) {
    if (!socket?.localPort || !socket.remotePort) return;
    if (!/^(::1|(::ffff:)?127\.\d+\.\d+\.\d+)$/.test(socket.remoteAddress ?? '')) return;
    const sequence = (sequences.get(socket) ?? 0) + 1;
    sequences.set(socket, sequence);
    const ports = incoming ? [socket.remotePort, socket.localPort] : [socket.localPort, socket.remotePort];
    return [...ports, sequence].join(':');
  }

  function send(observation: RequestObservation) {
    // The CLI publisher itself posts HTTP batches from this process.
    context.exit(() => publish(observation));
  }

  function onRequest({ request, response }: { request: IncomingMessage; response: ServerResponse }) {
    if (ignoredPort && request.socket.localPort === ignoredPort()) return;
    const started = performance.now();
    const observation: RequestObservation = {
      id: randomUUID(),
      service: service.slice(0, 128),
      port: request.socket.localPort,
      exchange: exchange(request.socket, true),
      method: (request.method || 'UNKNOWN').slice(0, 20),
      path: pathOnly(request.url || '/'),
      startedAt: Date.now(),
      state: 'pending',
      statusCode: null,
      durationMs: null,
    };
    // Node publishes the start in the parser's async scope just before the
    // request listener. Each request replaces the scope, including keep-alive.
    context.enterWith(observation.id);
    const finish = () => {
      response.off('finish', finish);
      response.off('close', finish);
      send({
        ...observation,
        state: response.writableFinished ? 'completed' : 'aborted',
        statusCode: response.headersSent ? response.statusCode : null,
        durationMs: Math.round((performance.now() - started) * 10) / 10,
      });
    };
    response.once('finish', finish);
    response.once('close', finish);
    send(observation);
  }

  const clients = new WeakMap<object, { observation: RequestObservation; start: number }>();
  function startCall(request: object, origin: string, method: string, path: string) {
    const parentId = context.getStore();
    if (!parentId) return;
    let destination: URL;
    try { destination = new URL(origin); } catch { return; }
    if (!destination.host) return;
    if (destination.hostname === '127.0.0.1' && Number(destination.port) === ignoredPort?.()) return;
    clients.set(request, {
      start: performance.now(),
      observation: {
        id: randomUUID(), parentId, service: destination.host.slice(0, 128),
        method: method.slice(0, 20), path: pathOnly(path), startedAt: Date.now(),
        state: 'pending', statusCode: null, durationMs: null,
      },
    });
  }

  function onSocket({ request, socket }: { request: object; socket: Socket }) {
    const key = exchange(socket, false);
    const call = clients.get(request);
    if (call) call.observation.exchange = key;
  }

  function finishCall(request: object, statusCode?: number) {
    const call = clients.get(request);
    if (!call || (statusCode && statusCode < 200 && statusCode !== 101)) return;
    clients.delete(request);
    send({
      ...call.observation,
      state: statusCode ? 'completed' : 'aborted',
      statusCode: statusCode ?? null,
      durationMs: Math.round((performance.now() - call.start) * 10) / 10,
    });
  }

  function onClient({ request }: { request: ClientRequest }) {
    const host = request.getHeader('host') || request.host;
    startCall(request, request.protocol + '//' + host, request.method, request.path || '/');
    const socket = request.socket;
    if (socket?.connecting) socket.once('connect', () => onSocket({ request, socket }));
    else if (socket) onSocket({ request, socket });
    if (clients.has(request)) request.once('close', () => finishCall(request));
  }

  interface UndiciRequest { origin: string; method: string; path: string }
  const listeners: Record<string, (message: any) => void> = {
    'http.server.request.start': onRequest,
    'http.client.request.start': onClient,
    'http.client.response.finish': ({ request, response }) => finishCall(request, response.statusCode),
    'undici:request:create': ({ request }: { request: UndiciRequest }) =>
      startCall(request, request.origin, request.method, request.path || '/'),
    'undici:client:sendHeaders': onSocket,
    'undici:request:headers': ({ request, response }) => finishCall(request, response.statusCode),
    'undici:request:error': ({ request }) => finishCall(request),
  };
  for (const [channel, listener] of Object.entries(listeners)) subscribe(channel, listener);
  return () => {
    for (const [channel, listener] of Object.entries(listeners)) unsubscribe(channel, listener);
    context.disable();
  };
}
