const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { createServer } = require('node:net');
const { resolve } = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { test } = require('node:test');

const launcher = process.env.BACKENDBHAI_TEST_BIN || resolve(__dirname, '../bin/backendbhai.js');
const localEnv = { ...process.env };
delete localEnv.BACKENDBHAI_EMBEDDED;
delete localEnv.OTEL_EXPORTER_OTLP_ENDPOINT;
delete localEnv.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT;
const fixture = `
  import { createServer, get } from 'node:http';
  const inventory = createServer((req, res) => {
    res.statusCode = req.url.startsWith('/missing') ? 404 : 200;
    res.end('stock');
  });
  inventory.listen(0, '127.0.0.1');
  const server = createServer(async (req, res) => {
    if (req.url === '/shutdown') {
      inventory.close();
      res.end('bye', () => server.close());
      process.exitCode = 7;
    } else if (req.url === '/local') {
      const upstream = await fetch('http://127.0.0.1:' + server.address().port + '/internal');
      res.end(await upstream.text());
    } else if (req.url === '/checkout' || req.url === '/lookup') {
      const url = 'http://127.0.0.1:' + inventory.address().port;
      if (req.url === '/checkout') {
        await Promise.all(['/stock', '/missing'].map(async path => {
          await (await fetch(url + path + '?secret=private')).text();
        }));
      } else {
        await new Promise(resolve => get(url + '/price?token=private', response => {
          response.resume();
          response.once('end', resolve);
        }));
      }
      res.end('done');
    } else if (req.url.startsWith('/slow')) {
      const timer = setTimeout(() => res.end('slow'), 750);
      res.once('close', () => clearTimeout(timer));
    } else {
      res.statusCode = req.url === '/error' ? 500 : 200;
      res.end('fixture');
    }
  });
  server.listen(0, '127.0.0.1', () => console.log('Fixture: http://127.0.0.1:' + server.address().port));
`;

async function* readEvents(stream) {
  const decoder = new TextDecoder();
  let buffer = '';
  for await (const chunk of stream) {
    buffer += decoder.decode(chunk, { stream: true });
    let end = buffer.indexOf('\n\n');
    while (end !== -1) {
      const event = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      const data = event.split('\n').find(line => line.startsWith('data: '));
      if (data) yield JSON.parse(data.slice(6));
      end = buffer.indexOf('\n\n');
    }
  }
}

test('CLI serves the topology dashboard and its live request data', { timeout: 15_000 }, async () => {
  const app = spawn(process.execPath, [launcher, process.execPath, '--input-type=module', '-e', fixture], {
    env: { ...localEnv, BACKENDBHAI_PORT: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const exited = once(app, 'close');
  let output = '';
  app.stdout.on('data', chunk => { output += chunk; });
  app.stderr.on('data', chunk => { output += chunk; });
  let target;
  const stream = new AbortController();
  const timeout = setTimeout(() => stream.abort(), 10_000);

  try {
    let inspector;
    for (let attempt = 0; attempt < 100; attempt++) {
      inspector = output.match(/Inspector: (http:\/\/127\.0\.0\.1:\d+)/)?.[1];
      target = output.match(/Fixture: (http:\/\/127\.0\.0\.1:\d+)/)?.[1];
      if ((inspector && target) || app.exitCode !== null) break;
      await delay(30);
    }
    assert.ok(inspector && target, output);
    const dashboard = await fetch(inspector);
    assert.equal(dashboard.status, 200);
    const html = await dashboard.text();
    assert.match(html, /<title>BackendBhai — Backend DevTools<\/title>/);
    assert.match(html, /<meta name="backendbhai-mode" content="local"/);
    const script = html.match(/src="(\/assets\/[^" ]+\.js)"/)?.[1];
    assert.ok(script);
    const bundle = await fetch(inspector + script);
    assert.equal(bundle.status, 200);
    assert.match(await bundle.text(), /System Topology Graph/);
    assert.equal((await fetch(inspector + '/api/local/events', { headers: { origin: 'https://example.test' } })).status, 403);
    assert.equal((await fetch(inspector + '/api/local/ingest', { method: 'POST', body: '[]' })).status, 401);

    const events = await fetch(inspector + '/api/local/events', { signal: stream.signal });
    const updates = readEvents(events.body);
    assert.deepEqual((await updates.next()).value, { type: 'connected' });
    const api = async path => (await fetch(inspector + '/api/v1/' + path)).json();
    assert.deepEqual(await api('topology'), { data: { nodes: [], edges: [] } });

    const slow = fetch(target + '/slow?secret=fixture');
    const pending = (await updates.next()).value.data;
    assert.equal(pending.state, 'pending');
    assert.equal(pending.path, '/slow');
    assert.equal(pending.statusCode, null);
    assert.deepEqual((await api('requests')).data[0], pending);
    const tracePath = 'traces/' + pending.traceId + '/path';
    assert.equal((await api(tracePath)).path[0].totalDurationMs, null);
    assert.equal(await (await slow).text(), 'slow');
    const completed = (await updates.next()).value.data;
    assert.equal(completed.traceId, pending.traceId);
    assert.equal(completed.state, 'completed');
    assert.equal(completed.statusCode, 200);
    assert.ok(completed.durationMs >= 700);
    const [node] = (await api('topology')).data.nodes;
    assert.equal(node.id, completed.rootService);
    assert.equal(node.spanCount, 1);
    assert.equal(node.p95DurationMs, Math.round(completed.durationMs));
    const [hop] = (await api(tracePath)).path;
    assert.equal(hop.totalDurationMs, completed.durationMs);
    assert.equal(hop.selfTimeMs, null);

    const cancelled = new AbortController();
    const slowAgain = fetch(target + '/slow', { signal: cancelled.signal }).catch(error => error);
    const nextPending = (await updates.next()).value.data;
    cancelled.abort();
    assert.equal((await slowAgain).name, 'AbortError');
    const aborted = (await updates.next()).value.data;
    assert.equal(aborted.traceId, nextPending.traceId);
    assert.equal(aborted.state, 'aborted');
    assert.equal(aborted.statusCode, null);

    assert.equal((await fetch(target + '/error')).status, 500);
    assert.equal((await updates.next()).value.data.state, 'pending');
    assert.equal((await updates.next()).value.data.statusCode, 500);

    await Promise.all(['/checkout', '/lookup'].map(path => fetch(target + path)));
    let requests;
    for (let attempt = 0; attempt < 50; attempt++) {
      requests = (await api('requests')).data;
      if (requests.filter(req => req.state === 'completed' && req.callCount > 0).length === 2) break;
      await delay(20);
    }
    const pathFor = async path => (await api('traces/' + requests.find(req => req.path === path).traceId + '/path')).path;
    const checkout = await pathFor('/checkout');
    const lookup = await pathFor('/lookup');
    assert.deepEqual(checkout[0].calls.map(call => call.operation).sort(), ['GET /missing', 'GET /stock']);
    assert.deepEqual(lookup[0].calls.map(call => call.operation), ['GET /price']);
    assert.equal(lookup[0].calls[0].statusCode, 200);
    assert.equal(checkout[0].calls.find(call => call.operation === 'GET /missing').statusCode, 404);
    assert.equal(checkout.length, 2);
    assert.equal(JSON.stringify([requests, checkout, lookup]).includes('private'), false);
    const graph = (await api('topology')).data;
    assert.equal(graph.nodes.length, 2);
    assert.equal(graph.edges.length, 1);
    assert.equal(graph.edges[0].source, checkout[0].serviceName);
    assert.equal(graph.edges[0].target, checkout[1].serviceName);
    assert.equal(graph.edges[0].requestCount, 3);
    assert.equal(graph.edges[0].errorCount, 1);

    await fetch(target + '/local');
    for (let attempt = 0; attempt < 50; attempt++) {
      requests = (await api('requests')).data;
      if (requests.find(req => req.path === '/local')?.callCount) break;
      await delay(20);
    }
    const local = await pathFor('/local');
    assert.equal(local.length, 2);
    const localGraph = (await api('topology')).data;
    assert.ok(localGraph.edges.some(edge => edge.source === local[0].serviceName && edge.target === local[1].serviceName));
    assert.equal(localGraph.nodes.find(node => node.id === local[1].serviceName).label, 'GET /internal');

    assert.equal(await (await fetch(target + '/shutdown')).text(), 'bye');
    target = undefined;
    assert.deepEqual(await exited, [7, null]);
    await assert.rejects(fetch(inspector));
  } finally {
    clearTimeout(timeout);
    stream.abort();
    if (target) await fetch(target + '/shutdown', { signal: AbortSignal.timeout(1000) }).catch(() => {});
    if (app.exitCode === null) app.kill();
  }
});

test('CLI still runs the application when the inspector port is occupied', { timeout: 10_000 }, async () => {
  const occupied = createServer();
  occupied.listen(0, '127.0.0.1');
  await once(occupied, 'listening');
  try {
    const app = spawn(process.execPath, [launcher, process.execPath, '-e', 'process.exitCode = 3;'], {
      env: { ...localEnv, BACKENDBHAI_PORT: String(occupied.address().port) },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let warnings = '';
    app.stderr.on('data', chunk => { warnings += chunk; });
    assert.deepEqual(await once(app, 'close'), [3, null]);
    assert.match(warnings, /Local inspector unavailable/);
  } finally {
    occupied.close();
  }
});
