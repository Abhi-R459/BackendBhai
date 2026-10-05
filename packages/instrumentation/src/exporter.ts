import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { BackendBhaiConfig } from './config';

export function createExporter(config: BackendBhaiConfig): OTLPTraceExporter {
  const endpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT || `http://localhost:${config.collectorPort}/v1/traces`;
  
  return new OTLPTraceExporter({
    url: endpoint,
    // Provide some default headers if needed in the future
    headers: {},
  });
}
