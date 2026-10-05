import { NodeSDK } from '@opentelemetry/sdk-node';
import { Resource } from '@opentelemetry/resources';
import { SemanticResourceAttributes } from '@opentelemetry/semantic-conventions';
import { getAutoInstrumentations } from './instrumentations';
import { createExporter } from './exporter';
import { resolveConfig } from './config';

let sdkInstance: NodeSDK | null = null;

export function startInstrumentation() {
  if (sdkInstance) {
    return;
  }

  const config = resolveConfig();

  // If embedded mode is enabled, we'd start the embedded collector here.
  // We'll add embedded mode in Sprint 2. For now, we just log.
  if (config.embedded) {
    console.log(`[BackendBhai] Instrumentation starting for "${config.serviceName}" (embedded mode placeholder)`);
  } else {
    console.log(`[BackendBhai] Instrumentation starting for "${config.serviceName}"`);
  }

  const exporter = createExporter(config);
  
  sdkInstance = new NodeSDK({
    resource: new Resource({
      [SemanticResourceAttributes.SERVICE_NAME]: config.serviceName,
    }),
    traceExporter: exporter,
    instrumentations: getAutoInstrumentations(config),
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
