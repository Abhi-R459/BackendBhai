#!/usr/bin/env node
const spawn = require('cross-spawn');
const { constants } = require('node:os');

async function main() {
  const [command, ...args] = process.argv.slice(2);
  if (!command || command === '--help' || command === '-h') {
    console.log('Usage: backendbhai <command> [args...]');
    console.log('Example: backendbhai node server.js');
    process.exitCode = command ? 0 : 1;
    return;
  }

  const { resolveConfig } = require('../dist/config.js');
  const config = resolveConfig();
  const env = { ...process.env };
  let inspector;
  let preload;
  if (config.embedded) {
    try {
      preload = require.resolve('../dist/local/preload.js');
      const { startLocalInspector } = require('../dist/local/server.js');
      inspector = await startLocalInspector(config.port);
      env.BACKENDBHAI_INSPECTOR_INGEST = inspector.url + '/api/local/ingest';
      env.BACKENDBHAI_INSPECTOR_TOKEN = inspector.token;
      console.log('[BackendBhai] Inspector: ' + inspector.url);
    } catch (err) {
      preload = undefined;
      console.warn('[BackendBhai] Local inspector unavailable: ' + err.message);
    }
  } else {
    preload = require.resolve('../dist/index.js');
  }

  if (preload) {
    const normalized = process.platform === 'win32' ? preload.replace(/\\/g, '/') : preload;
    const quoted = normalized.replace(/[\\"]/g, '\\$&');
    env.NODE_OPTIONS = ((env.NODE_OPTIONS || '') + ' --require "' + quoted + '"').trim();
  }

  const child = spawn(command, args, { stdio: 'inherit', env });
  let stopTimeout;
  const forwardSignal = signal => {
    if (stopTimeout) return;
    child.kill(signal);
    stopTimeout = setTimeout(() => child.kill('SIGKILL'), 5000);
    stopTimeout.unref();
  };
  const interrupt = () => forwardSignal('SIGINT');
  const terminate = () => forwardSignal('SIGTERM');
  process.once('SIGINT', interrupt);
  process.once('SIGTERM', terminate);

  let spawnFailed = false;
  child.on('error', err => {
    spawnFailed = true;
    console.error('[BackendBhai] Failed to start subprocess: ' + err.message);
  });
  const exitCode = await new Promise(resolve => {
    child.once('close', (code, signal) => resolve(code ?? (128 + (constants.signals[signal] || 0))));
  });
  clearTimeout(stopTimeout);
  process.off('SIGINT', interrupt);
  process.off('SIGTERM', terminate);
  await inspector?.close();
  process.exitCode = spawnFailed ? 1 : exitCode;
}

main().catch(err => {
  console.error(err);
  process.exitCode = 1;
});
