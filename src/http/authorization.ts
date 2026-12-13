import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';
import type { AuthInfo } from '@modelcontextprotocol/server';
import type { HttpConfig } from '../config.js';
import type { ToolName } from '../app.js';
import { createHash, timingSafeEqual } from 'node:crypto';

export const scopes = ['mcp:read', 'mcp:write:docs', 'mcp:write:gmail', 'mcp:admin:credentials'];
export class HttpError extends Error {
  constructor(public readonly status: number, public readonly code: string, message: string) { super(message); }
}
export interface Principal { clientId: string; scopes: string[]; authInfo: AuthInfo }
export interface AccessVerifier { verify(header: string | undefined): Promise<Principal> }

export class BearerVerifier implements AccessVerifier {
  private readonly backendHash: Buffer;
  private readonly adminHash: Buffer;
  constructor(private readonly config: HttpConfig) {
    this.backendHash = this.hash(config.bearerToken ?? '');
    this.adminHash = this.hash(config.adminToken ?? '');
  }
  private hash(value: string) { return createHash('sha256').update(value).digest(); }
  async verify(header: string | undefined): Promise<Principal> {
    if (/[\r\n]/.test(header ?? '')) throw new HttpError(401, 'UNAUTHORIZED', 'A valid server access token is required.');
    const match = /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(header ?? '');
    if (!match?.[1]) throw new HttpError(401, 'UNAUTHORIZED', 'A valid server access token is required.');
    const token = match[1], hash = this.hash(token);
    const backend = timingSafeEqual(hash, this.backendHash), operator = timingSafeEqual(hash, this.adminHash);
    if (!backend && !(this.config.adminToken && operator)) throw new HttpError(401, 'UNAUTHORIZED', 'The server access token is invalid.');
    const clientId = backend ? 'trusted-backend' : 'credential-operator';
    const granted = backend ? this.config.bearerScopes : ['mcp:admin:credentials'];
    return { clientId, scopes: granted, authInfo: { token, clientId, scopes: granted, resource: new URL(this.config.publicUrl) } };
  }
}

export class JwtVerifier implements AccessVerifier {
  private readonly keys: JWTVerifyGetKey;
  constructor(private readonly config: HttpConfig, keys?: JWTVerifyGetKey) {
    this.keys = keys ?? createRemoteJWKSet(new URL(config.jwksUrl), { timeoutDuration: 5000, cooldownDuration: 30000, cacheMaxAge: 600000 });
  }
  async verify(header: string | undefined): Promise<Principal> {
    const match = /^Bearer ([A-Za-z0-9_.-]+)$/i.exec(header ?? '');
    if (!match?.[1] || match[1].length > 16000) throw new HttpError(401, 'UNAUTHORIZED', 'A valid MCP resource access token is required.');
    const token = match[1];
    try {
      const { payload } = await jwtVerify(token, this.keys, { issuer: this.config.issuer,
        audience: this.config.audience, algorithms: ['RS256', 'ES256'], requiredClaims: ['exp', 'iat', 'sub'], clockTolerance: 5 });
      const client = payload.client_id ?? payload.azp ?? (payload.sub?.endsWith('@clients') ? payload.sub.slice(0, -8) : undefined);
      if (typeof client !== 'string' || ![...this.config.clientIds, ...this.config.adminClientIds].includes(client)) {
        throw new HttpError(403, 'CLIENT_DENIED', 'This client is not permitted to use the server.');
      }
      const granted = typeof payload.scope === 'string' ? payload.scope.split(/\s+/).filter(Boolean) : [];
      if (Array.isArray(payload.permissions)) for (const scope of payload.permissions) if (typeof scope === 'string') granted.push(scope);
      const unique = [...new Set(granted)];
      return { clientId: client, scopes: unique, authInfo: { token, clientId: client, scopes: unique,
        expiresAt: payload.exp, resource: new URL(this.config.publicUrl) } };
    } catch (e) {
      if (e instanceof HttpError) throw e;
      throw new HttpError(401, 'UNAUTHORIZED', 'The MCP access token is invalid, expired, or cannot be verified.');
    }
  }
}

export function requiredScope(tool: ToolName, args: unknown, globalDryRun: boolean) {
  const preview = globalDryRun || (!!args && typeof args === 'object' && 'dry_run' in args && args.dry_run === true);
  if (tool === 'google_auth_status' || tool === 'google_docs_get_document_info' || tool === 'google_docs_read_document' || tool === 'gmail_get_operation_status' || preview) return 'mcp:read';
  return tool.startsWith('google_docs_') ? 'mcp:write:docs' : 'mcp:write:gmail';
}

export class WindowLimiter {
  private readonly windows = new Map<string, { start: number; count: number }>();
  constructor(private readonly max: number, private readonly clock: () => number = Date.now) {}
  take(key: string) {
    const now = this.clock();
    let state = this.windows.get(key);
    if (!state || now - state.start >= 60000) {
      if (this.windows.size >= 2000) this.windows.delete(this.windows.keys().next().value!);
      state = { start: now, count: 0 }; this.windows.set(key, state);
    }
    if (++state.count > this.max) throw new HttpError(429, 'RATE_LIMITED', 'HTTP request limit reached. Wait before retrying.');
  }
}
