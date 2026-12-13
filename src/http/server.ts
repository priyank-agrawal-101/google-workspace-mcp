import { createServer as createNodeServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { open, mkdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { toNodeHandler, toWebRequest, hostHeaderValidation } from '@modelcontextprotocol/node';
import { Application, type Dependencies, type ToolName } from '../app.js';
import type { Config } from '../config.js';
import { createServer } from '../server.js';
import { createVisitorMcp } from '../m3-report-email.js';
import { EncryptedCredentialStore } from '../auth/encrypted-credential-store.js';
import { GoogleAuth } from '../auth/oauth.js';
import { Operations } from '../persistence/operations.js';
import { createLogger } from '../logger.js';
import { HttpError, JwtVerifier, BearerVerifier, WindowLimiter, scopes, requiredScope, type AccessVerifier } from './authorization.js';

export interface HttpDependencies extends Dependencies {
  verifier?: AccessVerifier;
  store?: EncryptedCredentialStore;
  app?: Pick<Application, 'call' | 'close'>;
}
export async function startHttpServer(config: Config, deps: HttpDependencies = {}) {
  if (!config.http) throw new Error('HTTP configuration required');
  const settings = config.http;
  const log = deps.log ?? createLogger(config.logLevel);
  const store = deps.store ?? new EncryptedCredentialStore(config.credentialPath, config.encryptionKey!);
  const app = deps.app ?? new Application(config, { ...deps, auth: deps.auth ?? new GoogleAuth(config, store) });
  const verifier = deps.verifier ?? (settings.authMode === 'bearer' ? new BearerVerifier(settings) : new JwtVerifier(settings));
  const clientLimit = new WindowLimiter(settings.maxRequestsPerMinute);
  const publicLimit = new WindowLimiter(settings.maxRequestsPerMinute * 2);
  let closing = false, replacing = false, activeTools = 0;
  const metadataPath = '/.well-known/oauth-protected-resource/mcp';
  const metadataUrl = new URL(metadataPath, settings.publicUrl).toString();
  const publicHost = new URL(settings.publicUrl).hostname;
  const hostGuard = hostHeaderValidation([publicHost]);
  const healthGuard = hostHeaderValidation([publicHost, 'healthcheck.railway.app']);
  const json = (res: ServerResponse, status: number, value: unknown) => {
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }); res.end(JSON.stringify(value));
  };
  const ready = async () => {
    await mkdir(config.dataDir, { recursive: true, mode: 0o700 });
    const probe = join(config.dataDir, `.ready-${randomUUID()}`);
    const file = await open(probe, 'wx', 0o600);
    try { await file.writeFile('readiness'); await file.sync(); } finally { await file.close(); await unlink(probe); }
    await store.load(); // Absence is a valid preview-only state, corruption is not.
    const repository = new Operations(config.sqlitePath);
    repository.close();
  };
  await ready();
  const visitor = createVisitorMcp(config, process.env, {auth: deps.auth, api: deps.api});
  const handler = createMcpHandler(ctx => {
    const principal = ctx.authInfo;
    return createServer({ call: async (tool: ToolName, args: unknown) => {
      if (closing || replacing) return { status: 'error', code: 'CONFLICT', message: 'Server is draining or replacing credentials; no new action was started.', retryable: false };
      if (!principal || !settings.clientIds.includes(principal.clientId) || !principal.scopes.includes(requiredScope(tool, args, config.dryRun))) {
        return { status: 'error', code: 'PERMISSION_DENIED', message: 'This client lacks permission for the tool operation.', retryable: false };
      }
      activeTools++;
      try { return await app.call(tool, args); } finally { activeTools--; }
    } });
  }, { legacy: 'stateless', responseMode: settings.responseMode, maxRequestBodySize: settings.maxBodyBytes, maxSubscriptions: 32,
    onerror: () => log({ category: 'MCP_HTTP_ERROR' }),
    logger: { debug: () => {}, warn: () => log({ category: 'MCP_HTTP_WARNING' }) } });
  const mcp = toNodeHandler(handler, { maxRequestBodySize: settings.maxBodyBytes, onerror: () => log({ category: 'HTTP_ADAPTER_ERROR' }) });
  const serve = async (req: IncomingMessage, res: ServerResponse) => {
    const path = new URL(req.url ?? '/', settings.publicUrl).pathname;
    const health = path === '/healthz' || path === '/readyz';
    if (!(health ? healthGuard : hostGuard)(req, res)) return;
    const origin = req.headers.origin;
    if (origin !== undefined && (typeof origin !== 'string' || ![new URL(settings.publicUrl).origin, ...settings.allowedOrigins].includes(origin))) {
      throw new HttpError(403, 'ORIGIN_DENIED', 'Origin is not allowed.');
    }
    res.setHeader('Cache-Control', 'no-store');
    if (origin) {
      res.setHeader('Access-Control-Allow-Origin', origin); res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Expose-Headers', 'WWW-Authenticate,Mcp-Session-Id,Mcp-Protocol-Version');
    }
    if (closing) throw new HttpError(503, 'DRAINING', 'Server is shutting down.');
    if (health && req.method === 'GET') {
      if (path === '/readyz') { try { await ready(); } catch { json(res, 503, { status: 'not_ready' }); return; } }
      json(res, 200, { status: 'ok' }); return;
    }
    publicLimit.take(req.socket.remoteAddress ?? 'unknown');
    if (req.method === 'GET' && path === metadataPath) {
      if (settings.authMode === 'bearer') { json(res, 404, { status: 'not_found' }); return; }
      json(res, 200, { resource: settings.publicUrl, authorization_servers: [settings.issuer],
        scopes_supported: scopes, bearer_methods_supported: ['header'], resource_name: 'Google Workspace MCP' }); return;
    }
    if (path === '/m3/mcp' && visitor) {
      if (replacing) throw new HttpError(409, 'BUSY', 'Credentials are being replaced.');
      activeTools++;
      try { await visitor.handle(req, res); } finally { activeTools--; }
      return;
    }
    if (path !== '/mcp' && path !== '/admin/credentials') { json(res, 404, { status: 'not_found' }); return; }
    if (req.method === 'OPTIONS' && path === '/mcp') {
      res.setHeader('Access-Control-Allow-Methods', 'POST,GET,DELETE,OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Authorization,Content-Type,Accept,Mcp-Protocol-Version,Mcp-Session-Id,Mcp-Param-Name');
      res.writeHead(204); res.end(); return;
    }
    if (path === '/admin/credentials' && !settings.provisioningEnabled) { json(res, 404, { status: 'not_found' }); return; }
    const principal = await verifier.verify(typeof req.headers.authorization === 'string' ? req.headers.authorization : undefined);
    clientLimit.take(principal.clientId);
    if (path === '/admin/credentials') {
      if (req.method !== 'POST') throw new HttpError(405, 'METHOD_NOT_ALLOWED', 'Use POST.');
      if (!settings.adminClientIds.includes(principal.clientId) || !principal.scopes.includes('mcp:admin:credentials')) {
        throw new HttpError(403, 'ADMIN_REQUIRED', 'Credential provisioning requires a dedicated authorized operator.');
      }
      if (replacing || activeTools > 0) throw new HttpError(409, 'BUSY', 'Wait until all tool calls finish before provisioning credentials.');
      if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] ?? '')) throw new HttpError(415, 'INVALID_CONTENT_TYPE', 'Use application/json.');
      replacing = true;
      try {
        const request = await toWebRequest(req, undefined, { maxRequestBodySize: Math.min(settings.maxBodyBytes, 100000) });
        let envelope: unknown; try { envelope = await request.json(); } catch { throw new HttpError(400, 'INVALID_ENVELOPE', 'Invalid encrypted credential envelope.'); }
        try { await store.provision(envelope); } catch { throw new HttpError(400, 'INVALID_ENVELOPE', 'Credential envelope could not be validated or persisted securely.'); }
        log({ category: 'CREDENTIAL_PROVISIONED' }); json(res, 200, { status: 'provisioned' });
      } finally { replacing = false; }
      return;
    }
    if (!settings.clientIds.includes(principal.clientId)) throw new HttpError(403, 'CLIENT_DENIED', 'This client is not permitted on the MCP endpoint.');
    await mcp(Object.assign(req, { auth: principal.authInfo }), res);
  };
  const server = createNodeServer((req, res) => {
    void serve(req, res).catch(error => {
      log({ category: error instanceof HttpError ? error.code : 'HTTP_ERROR' });
      if (res.headersSent) { res.end(); return; }
      const typed = error instanceof HttpError ? error : error?.name === 'RequestBodyTooLargeError'
        ? new HttpError(413, 'PAYLOAD_TOO_LARGE', 'Request body is too large.') : new HttpError(500, 'INTERNAL_ERROR', 'HTTP request failed.');
      if (typed.status === 401) res.setHeader('WWW-Authenticate', settings.authMode === 'bearer'
        ? 'Bearer realm="google-workspace-mcp"' : `Bearer resource_metadata="${metadataUrl}"`);
      if (typed.status === 429) res.setHeader('Retry-After', '60');
      json(res, typed.status, { status: 'error', code: typed.code, message: typed.message });
    });
  });
  server.requestTimeout = Math.max(config.requestTimeoutMs * 3, 30000);
  server.headersTimeout = 10000;
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(settings.port, settings.host, resolve); });
  let shutdown: Promise<boolean> | undefined;
  const close = () => shutdown ??= (async () => {
    closing = true;
    const closed = new Promise<void>(resolve => server.close(() => resolve()));
    const deadline = Date.now() + settings.shutdownMs;
    while ((activeTools > 0 || replacing) && Date.now() < deadline) await new Promise(r => setTimeout(r, 20));
    const drained = activeTools === 0 && !replacing;
    await handler.close(); server.closeAllConnections(); await closed;
    if (drained) await visitor?.close();
    if (drained) app.close();
    else log({ category: 'SHUTDOWN_OUTCOME_UNCERTAIN' });
    return drained;
  })();
  log({ category: 'HTTP_STARTED' });
  return { server, close };
}
