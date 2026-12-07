import { getNodeAutoInstrumentations } from '@opentelemetry/auto-instrumentations-node';
import { PrismaInstrumentation } from '@prisma/instrumentation';

export function getAutoInstrumentations(): any[] {
  return [
    getNodeAutoInstrumentations({
      '@opentelemetry/instrumentation-http': {
        ignoreIncomingRequestHook: (req) => {
          const url = req.url || '';
          if (url.includes('/health') || url.includes('/metrics')) {
            return true;
          }
          return false;
        },
      },
      '@opentelemetry/instrumentation-fs': {
        enabled: false,
      }
    }),
    new PrismaInstrumentation()
  ];
}
