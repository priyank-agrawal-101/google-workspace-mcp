import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { Application } from './app.js';
import { loadConfig } from './config.js';
import { loadEnvironment } from './environment.js';
import { createServer } from './server.js';
import { createLogger } from './logger.js';
import { safeError } from './errors.js';

try {
  loadEnvironment();
  const config = loadConfig();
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
} catch (e) {
  const error = safeError(e);
  process.stderr.write(JSON.stringify({ category: error.code, message: error.message }) + '\n');
  process.exitCode = 1;
}
