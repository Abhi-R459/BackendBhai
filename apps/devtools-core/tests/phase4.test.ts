import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { buildServer } from '../src/index.js';
import { pool } from '../src/db/connection.js';
import Fastify from 'fastify';
import { createRequire } from 'node:module';

// Use the same WebSocket implementation as the Fastify plugin on Node 20.
const resolve = createRequire(import.meta.url).resolve;
const WebSocketClient: typeof WebSocket = createRequire(resolve('@fastify/websocket'))('ws');

describe('Phase 4: WebSocket', () => {
  let server: ReturnType<typeof Fastify>;

  beforeAll(async () => {
    vi.spyOn(pool, 'query').mockResolvedValue({ rowCount: 1, rows: [{}] } as any);
    server = await buildServer();
    await server.listen({ host: '127.0.0.1', port: 0 });
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await server.close();
  });

  it('responds to the dashboard heartbeat', async () => {
    const client = new WebSocketClient('ws://127.0.0.1:' + (server.server.address() as { port: number }).port + '/ws');
    try {
      const messages = await new Promise<string[]>((resolve, reject) => {
        const received: string[] = [];
        client.addEventListener('error', reject, { once: true });
        client.addEventListener('message', event => {
          received.push(event.data);
          if (received.length === 1) client.send('ping');
          else resolve(received);
        });
      });
      expect(JSON.parse(messages[0]).type).toBe('connected');
      expect(messages[1]).toBe('pong');
    } finally {
      client.close();
    }
  });
});
