import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { BackendBhaiConfig } from './config';

export function createExporter(config: BackendBhaiConfig): OTLPTraceExporter {
  if (process.env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT || process.env.OTEL_EXPORTER_OTLP_ENDPOINT) {
    return new OTLPTraceExporter();
  }
  return new OTLPTraceExporter({ url: `http://localhost:${config.collectorPort}/v1/traces` });
}
