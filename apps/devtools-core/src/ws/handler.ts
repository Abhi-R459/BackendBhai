import { SocketStream } from '@fastify/websocket';
import { FastifyRequest } from 'fastify';
import type { StoredTraceSummary } from '../db/repositories/trace-repository.js';

export class WebSocketHandler {
  private clients = new Set<SocketStream>();
  private subscriptions = new Map<SocketStream, Set<string>>();

  handleConnection(connection: SocketStream, request: FastifyRequest) {
    this.clients.add(connection);
    this.subscriptions.set(connection, new Set());
    
    // 1. Send connected event
    connection.socket.send(JSON.stringify({
      type: 'connected',
      data: {
        serverVersion: '0.1.0',
        activeConnections: this.clients.size
      },
      timestamp: new Date().toISOString()
    }));

    connection.socket.on('close', () => {
      this.clients.delete(connection);
      this.subscriptions.delete(connection);
    });
    
    connection.socket.on('message', (message: string) => {
      const text = message.toString();
      if (text === 'ping') {
        connection.socket.send('pong');
        return;
      }
      try {
        const msg = JSON.parse(text);
        if (msg.type === 'subscribe_trace' && msg.data?.traceId) {
           this.subscriptions.get(connection)?.add(msg.data.traceId);
        } else if (msg.type === 'unsubscribe_trace' && msg.data?.traceId) {
           this.subscriptions.get(connection)?.delete(msg.data.traceId);
        }
      } catch {
        // Ignore invalid JSON
      }
    });
  }

  broadcastNewRequest(trace: StoredTraceSummary) {
    const summary = {
      traceId: trace.id,
      method: trace.method,
      path: trace.path,
      statusCode: trace.status_code,
      durationMs: Number(trace.duration_ms),
      timestamp: new Date(Number(trace.start_time)).toISOString(),
      services: trace.services || [],
      rootService: trace.root_service,
      hasError: (trace.status_code ?? 0) >= 400 || trace.status === 'error'
    };

    const payload = JSON.stringify({
      type: 'new_request',
      data: summary,
      timestamp: new Date().toISOString()
    });
    for (const client of this.clients) {
      if (client.socket.readyState === 1 /* WebSocket.OPEN */) {
        client.socket.send(payload);
      }
    }
  }
}

export const wsHandler = new WebSocketHandler();
