import { startInstrumentation } from './sdk';
import { resolveConfig, type BackendBhaiConfig } from './config';

// Auto-start when imported
startInstrumentation();

export { startInstrumentation, resolveConfig, type BackendBhaiConfig };
