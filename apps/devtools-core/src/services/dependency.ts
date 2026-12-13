type Attributes = Record<string, unknown>;

function httpUrl(attributes: Attributes) {
  try {
    return new URL(String(attributes['url.full'] || attributes['http.url']));
  } catch {
    return undefined;
  }
}

export function dependencyTarget(attributes: Attributes) {
  const peer = attributes['peer.service'] || attributes['service.peer.name'];
  if (peer) return String(peer).slice(0, 128);

  const address = attributes['server.address'] || attributes['net.peer.name'] || attributes['network.peer.address'] || attributes['net.peer.ip'];
  const port = attributes['server.port'] || attributes['net.peer.port'] || attributes['network.peer.port'];
  const db = attributes['db.system.name'] || attributes['db.system'];
  const namespace = attributes['db.namespace'] || attributes['db.name'];
  let target = '';
  if (address) {
    const host = String(address);
    const local = /^(localhost|127\.\d+\.\d+\.\d+|::1|\[::1\])$/i.test(host);
    if (local && port) target = (host === '::1' ? '[::1]' : host) + ':' + port;
    else if (local) target = httpUrl(attributes)?.host || host;
    else target = host;
  } else if (db) {
    target = namespace ? db + ':' + namespace : String(db);
  } else if (attributes['messaging.system']) {
    target = String(attributes['messaging.system']);
  } else {
    target = httpUrl(attributes)?.host || String(attributes['http.host'] || 'external-service');
  }
  return target.slice(0, 128);
}

export function httpOperation(attributes: Attributes, fallback: string) {
  const method = attributes['http.request.method'] || attributes['http.method'];
  const path = attributes['http.route'] || attributes['url.path'] || attributes['http.target'] || httpUrl(attributes)?.pathname;
  const operation = method && path ? method + ' ' + path : fallback;
  return operation.split(/[?#]/, 1)[0];
}
