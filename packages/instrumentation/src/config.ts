import fs from 'fs';
import path from 'path';

export interface BackendBhaiConfig {
  serviceName: string;
  port: number;
  collectorPort: number;
  embedded: boolean;
}

function detectServiceName(): string {
  // 1. Env vars
  if (process.env.BACKENDBHAI_SERVICE_NAME) return process.env.BACKENDBHAI_SERVICE_NAME;
  if (process.env.OTEL_SERVICE_NAME) return process.env.OTEL_SERVICE_NAME;

  // 2. Nearest package.json
  try {
    let currentDir = process.cwd();
    while (currentDir !== path.parse(currentDir).root) {
      const pkgPath = path.join(currentDir, 'package.json');
      if (fs.existsSync(pkgPath)) {
        const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
        if (pkg.name) return pkg.name;
      }
      currentDir = path.dirname(currentDir);
    }
  } catch (err) {
    // Ignore errors reading package.json
  }

  // 3. Fallback
  return 'unknown-service';
}

export function resolveConfig(): BackendBhaiConfig {
  // Can be extended to read backendbhai.config.js later
  return {
    serviceName: detectServiceName(),
    port: parseInt(process.env.BACKENDBHAI_PORT || '4000', 10),
    collectorPort: parseInt(process.env.BACKENDBHAI_COLLECTOR_PORT || '4318', 10),
    embedded: process.env.BACKENDBHAI_EMBEDDED !== 'false',
  };
}
