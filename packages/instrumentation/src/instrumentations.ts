import { getNodeAutoInstrumentations } from '@opentelemetry/auto-instrumentations-node';
import { BackendBhaiConfig } from './config';

export function getAutoInstrumentations(config: BackendBhaiConfig): any[] {
  return [
    getNodeAutoInstrumentations({
      // We can configure specific instrumentations here if needed.
      // E.g., ignoring /health routes for HTTP
      '@opentelemetry/instrumentation-http': {
        ignoreIncomingRequestHook: (req) => {
          // Ignore requests to /health or /metrics to avoid polluting traces
          const url = req.url || '';
          if (url.includes('/health') || url.includes('/metrics')) {
            return true;
          }
          return false;
        },
      },
      '@opentelemetry/instrumentation-express': {
        // Express-specific config
      },
      '@opentelemetry/instrumentation-fs': {
        // Generally we don't want every file system read to be a trace unless explicitly asked
        enabled: false,
      }
    }),
  ];
}
