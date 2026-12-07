import type { BackendBhaiConfig } from './config';
import { captureRequests } from './local/capture';
import { startLocalInspector } from './local/server';
import type { RequestObservation } from './local/types';

type LocalInspector = Awaited<ReturnType<typeof startLocalInspector>>;
let embeddedServerPromise: Promise<LocalInspector> | null = null;

export function startEmbeddedBackend(config: BackendBhaiConfig): Promise<LocalInspector> {
  if (embeddedServerPromise) return embeddedServerPromise;

  let inspector: LocalInspector | undefined;
  const buffered: RequestObservation[] = [];
  const stopCapture = captureRequests(observation => {
    if (inspector) inspector.publish(observation);
    else if (buffered.length < 256) buffered.push(observation);
  }, config.serviceName, () => inspector?.port);

  embeddedServerPromise = startLocalInspector(config.port, true).then(server => {
    inspector = server;
    for (const observation of buffered.splice(0)) server.publish(observation);
    console.log(`[BackendBhai] Inspector: ${server.url}`);
    return server;
  }).catch(err => {
    stopCapture();
    embeddedServerPromise = null;
    throw err;
  });

  return embeddedServerPromise;
}
