import { request } from 'node:http';
import { resolveConfig } from '../config';
import { captureRequests } from './capture';
import type { RequestObservation } from './types';

const endpoint = process.env.BACKENDBHAI_INSPECTOR_INGEST;
const token = process.env.BACKENDBHAI_INSPECTOR_TOKEN;
const port = Number(endpoint?.match(/^http:\/\/127\.0\.0\.1:(\d{1,5})\/api\/local\/ingest$/)?.[1]);

if (endpoint && port > 0 && port <= 65535 &&
    token && /^[\da-f]{64}$/.test(token)) {
  captureRequests(createPublisher(endpoint, token), resolveConfig().serviceName, () => port);
}

function createPublisher(target: string, token: string) {
  const queue: RequestObservation[] = [];
  let sending = false;

  const flush = () => {
    if (sending || queue.length === 0) return;
    sending = true;
    const body = JSON.stringify(queue.splice(0, 16));
    const post = request(target, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        'content-length': Buffer.byteLength(body),
      },
    }, response => {
      if (response.statusCode !== 204) queue.length = 0;
      response.on('error', () => { queue.length = 0; });
      response.resume();
    });
    post.setTimeout(1000, () => post.destroy());
    post.on('error', () => { queue.length = 0; });
    post.on('close', () => {
      sending = false;
      flush();
    });
    post.end(body);
  };

  return (observation: RequestObservation) => {
    if (queue.length >= 256) return;
    queue.push(observation);
    queueMicrotask(flush);
  };
}
