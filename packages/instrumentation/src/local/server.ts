import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { resolve } from 'node:path';
import { indexRequests, requestPath, requestSummary, requestTopology } from './dashboard';
import { parseObservation, RequestStore } from './store';
import type { RequestObservation } from './types';

const host = '127.0.0.1';
const maxBatchBytes = 128 * 1024;

function sendJson(reply: ServerResponse, data: unknown) {
  reply.writeHead(200, { 'content-type': 'application/json; charset=utf-8' }).end(JSON.stringify(data));
}

async function readBatch(request: IncomingMessage, reply: ServerResponse): Promise<unknown[] | undefined> {
  const chunks: Buffer[] = [];
  let size = 0;
  const stream = request.iterator({ destroyOnReturn: false });
  for await (const chunk of stream) {
    size += chunk.length;
    if (size > maxBatchBytes) {
      reply.writeHead(413, { connection: 'close' }).end();
      return;
    }
    chunks.push(chunk);
  }

  try {
    const batch: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (Array.isArray(batch) && batch.length <= 16) return batch;
  } catch {
    // A malformed batch never reaches the store.
  }
  reply.writeHead(400).end();
}

export async function startLocalInspector(port: number, unref = false) {
  const packagedUi = resolve(__dirname, '../public');
  const workspaceUi = resolve(__dirname, '../../../../apps/devtools-ui/dist');
  const directory = existsSync(resolve(packagedUi, 'index.html')) ? packagedUi : workspaceUi;
  const html = await readFile(resolve(directory, 'index.html'), 'utf8').catch(() => {
    throw new Error('Inspector UI is missing. Build the dashboard or use a packed installation.');
  });
  const index = html.replace('</head>', '<meta name="backendbhai-mode" content="local" /></head>');

  const token = randomBytes(32).toString('hex');
  const store = new RequestStore();
  const clients = new Set<ServerResponse>();
  let authority: string;

  const publish = (observation: RequestObservation) => {
    const recorded = store.accept(observation);
    if (!recorded || !clients.size) return;
    const data = requestSummary(recorded, indexRequests(store.snapshot()));
    const event = `data: ${JSON.stringify({ type: 'new_request', data })}\n\n`;
    for (const client of clients) {
      // Bound the write buffer when a tab stops reading updates.
      if (client.writableLength > 256 * 1024) client.destroy();
      else client.write(event);
    }
  };

  const handle = async (request: IncomingMessage, reply: ServerResponse) => {
    const { origin } = request.headers;
    if (request.headers.host !== authority || (origin && origin !== `http://${authority}`)) {
      reply.writeHead(403).end();
      return;
    }

    reply.setHeader('cache-control', 'no-store');
    reply.setHeader('x-content-type-options', 'nosniff');
    const url = new URL(request.url ?? '/', `http://${authority}`);
    const path = url.pathname;

    if (path === '/api/local/ingest' && request.method === 'POST') {
      if (request.headers.authorization !== `Bearer ${token}`) {
        reply.writeHead(401, { connection: 'close' }).end();
        return;
      }
      const batch = await readBatch(request, reply);
      if (!batch || reply.destroyed) return;
      for (const item of batch) {
        const observation = parseObservation(item);
        if (observation) publish(observation);
      }
      reply.writeHead(204).end();
      return;
    }

    if (request.method !== 'GET') {
      reply.writeHead(405).end();
      return;
    }

    if (path === '/api/v1/requests') {
      const limit = Math.max(1, Math.min(500, Number.parseInt(url.searchParams.get('limit') ?? '', 10) || 50));
      const requests = store.snapshot();
      const index = indexRequests(requests);
      sendJson(reply, { data: requests.slice(0, limit).map(request => requestSummary(request, index)) });
      return;
    }

    if (path === '/api/v1/topology') {
      sendJson(reply, { data: requestTopology(store.snapshot()) });
      return;
    }

    const traceId = path.match(/^\/api\/v1\/traces\/([\da-f-]{36})\/path$/)?.[1];
    if (traceId) {
      const observation = store.get(traceId);
      if (observation) sendJson(reply, requestPath(observation, store.snapshot()));
      else reply.writeHead(404).end();
      return;
    }

    if (path === '/api/local/events') {
      if (clients.size >= 8) {
        reply.writeHead(503).end();
        return;
      }
      reply.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
      reply.write('data: {"type":"connected"}\n\n');
      clients.add(reply);
      reply.once('close', () => clients.delete(reply));
      return;
    }

    if (path === '/') {
      reply.setHeader('content-security-policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'");
      reply.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(index);
      return;
    }

    const asset = path?.match(/^\/assets\/([\w.-]+\.(js|css))$/);
    if (asset) {
      const data = await readFile(resolve(directory, 'assets', asset[1])).catch(() => undefined);
      if (data) {
        reply.setHeader('cache-control', 'public, max-age=31536000, immutable');
        const contentType = asset[2] === 'js' ? 'text/javascript' : 'text/css';
        reply.writeHead(200, { 'content-type': `${contentType}; charset=utf-8` }).end(data);
        return;
      }
    }
    reply.writeHead(404).end();
  };

  const server = createServer({ requestTimeout: 5000, headersTimeout: 5000 }, (request, reply) => {
    void handle(request, reply).catch(() => {
      if (reply.headersSent) reply.destroy();
      else reply.writeHead(500, { connection: 'close' }).end();
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      resolve();
    });
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Inspector address unavailable');
  authority = `${host}:${address.port}`;

  if (unref) {
    server.unref();
    server.on('connection', socket => socket.unref());
  }

  return {
    url: `http://${authority}`,
    port: address.port,
    token,
    publish,
    close: () => new Promise<void>(resolve => {
      server.close(() => resolve());
      server.closeAllConnections();
    }),
  };
}
