import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { Application } from './app.js';
import { loadConfig } from './config.js';
import { loadEnvironment } from './environment.js';
import { createServer } from './server.js';
import { createLogger } from './logger.js';
import { safeError } from './errors.js';
import { startHttpServer } from './http/server.js';

try {
  loadEnvironment();
  const config = loadConfig();
  if (config.transport === 'streamable-http') {
    const http = await startHttpServer(config);
    let stopping = false;
    const stop = async () => { if (stopping) return; stopping = true; const drained = await http.close(); if (!drained) process.exit(1); };
    process.once('SIGINT', () => { void stop(); });
    process.once('SIGTERM', () => { void stop(); });
  } else {
    const app = new Application(config);
    const log = createLogger(config.logLevel);
    const handle = serveStdio(() => {
      const server = createServer(app);
      server.server.onclose = () => { app.close(); };
      return server;
    }, { onerror: () => log({ category: 'PROTOCOL_ERROR' }) });
    let closing = false;
    const close = async () => {
      if (closing) return; closing = true;
      await handle.close(); app.close();
    };
    process.once('SIGINT', () => { void close(); });
    process.once('SIGTERM', () => { void close(); });
    process.stdin.once('end', () => { void close(); });
  }
} catch (e) {
  const error = safeError(e);
  process.stderr.write(JSON.stringify({ category: error.code, message: error.message }) + '\n');
  process.exitCode = 1;
}
