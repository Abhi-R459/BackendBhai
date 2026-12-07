import { NodeSDK } from '@opentelemetry/sdk-node';
import { Resource } from '@opentelemetry/resources';
import { SemanticResourceAttributes } from '@opentelemetry/semantic-conventions';
import { getAutoInstrumentations } from './instrumentations';
import { createExporter } from './exporter';
import { resolveConfig } from './config';
import { startEmbeddedBackend } from './embedded';

let sdkInstance: NodeSDK | null = null;

export function startInstrumentation() {
  if (sdkInstance) {
    return;
  }

  const config = resolveConfig();

  if (config.embedded) {
    if (process.env.BACKENDBHAI_INSPECTOR_INGEST && process.env.BACKENDBHAI_INSPECTOR_TOKEN) return;
    startEmbeddedBackend(config).catch((err: Error) => {
      console.warn(`[BackendBhai] Local inspector unavailable: ${err.message}`);
    });
    return;
  }

  console.log(`[BackendBhai] Instrumentation starting for "${config.serviceName}"`);
  const exporter = createExporter(config);
  
  sdkInstance = new NodeSDK({
    resource: new Resource({
      [SemanticResourceAttributes.SERVICE_NAME]: config.serviceName,
    }),
    traceExporter: exporter,
    instrumentations: getAutoInstrumentations(),
  });

  try {
    sdkInstance.start();
    console.log('[BackendBhai] Auto-instrumentation activated');
  } catch (err) {
    console.error('[BackendBhai] Error starting instrumentation:', err);
  }

  // Graceful shutdown
  const shutdown = () => {
    if (sdkInstance) {
      sdkInstance.shutdown()
        .then(() => console.log('[BackendBhai] Instrumentation shut down successfully'))
        .catch((err) => console.error('[BackendBhai] Error shutting down instrumentation', err))
        .finally(() => process.exit(0));
    }
  };

  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}
