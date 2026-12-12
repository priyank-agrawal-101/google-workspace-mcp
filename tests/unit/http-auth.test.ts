import { beforeAll, describe, expect, it } from 'vitest';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';
import { loadConfig } from '../../src/config.js';
import { randomBytes } from 'node:crypto';
import { JwtVerifier, requiredScope, WindowLimiter } from '../../src/http/authorization.js';

const http = loadConfig({ MCP_TRANSPORT: 'streamable-http', CREDENTIAL_STORE: 'encrypted-file',
  CREDENTIAL_ENCRYPTION_KEY: randomBytes(32).toString('base64'), MCP_PUBLIC_URL: 'https://mcp.example.com/mcp',
  MCP_AUTH_ISSUER: 'https://issuer.example.com/', MCP_AUTH_ALLOWED_CLIENT_IDS: 'backend', MCP_ADMIN_CLIENT_IDS: 'operator' }).http!;
let pair: Awaited<ReturnType<typeof generateKeyPair>>, verifier: JwtVerifier;
beforeAll(async () => {
  pair = await generateKeyPair('RS256');
  verifier = new JwtVerifier(http, createLocalJWKSet({ keys: [{ ...await exportJWK(pair.publicKey), kid: 'test', alg: 'RS256' }] }));
});
const sign = (payload = { client_id: 'backend', scope: 'mcp:read' }, issuer = http.issuer, audience = http.audience, expires = '5m') =>
  new SignJWT(payload).setProtectedHeader({ alg: 'RS256', kid: 'test' }).setIssuer(issuer).setAudience(audience)
    .setSubject('backend@clients').setIssuedAt().setExpirationTime(expires).sign(pair.privateKey);
describe('managed issuer access verification', () => {
  it('accepts a signed resource token with an approved client and scopes', async () => {
    const token = await sign(); const principal = await verifier.verify(`Bearer ${token}`);
    expect(principal.clientId).toBe('backend'); expect(principal.scopes).toEqual(['mcp:read']);
  });
  it.each([undefined, 'Basic token', 'Bearer bad', 'Bearer token\nSECRET'])('rejects missing/malformed auth %j', async header => {
    await expect(verifier.verify(header)).rejects.toMatchObject({ status: 401 });
  });
  it('rejects incorrect issuer/audience, expired JWT and unapproved client', async () => {
    await expect(verifier.verify(`Bearer ${await sign(undefined, 'https://evil.example/')}`)).rejects.toMatchObject({ status: 401 });
    await expect(verifier.verify(`Bearer ${await sign(undefined, undefined, 'different-audience')}`)).rejects.toMatchObject({ status: 401 });
    await expect(verifier.verify(`Bearer ${await sign(undefined, undefined, undefined, '-60s')}`)).rejects.toMatchObject({ status: 401 });
    await expect(verifier.verify(`Bearer ${await sign({ client_id: 'intruder', scope: 'mcp:read' })}`)).rejects.toMatchObject({ status: 403 });
  });
  it('maps tool scopes without bypassing live-write requirements', () => {
    expect(requiredScope('gmail_send_email', { dry_run: true }, false)).toBe('mcp:read');
    expect(requiredScope('gmail_send_email', {}, true)).toBe('mcp:read');
    expect(requiredScope('gmail_send_email', {}, false)).toBe('mcp:write:gmail');
    expect(requiredScope('google_docs_append_text', {}, false)).toBe('mcp:write:docs');
  });
  it('enforces per-client windows and permits later requests after expiry', () => {
    let now = 0; const limit = new WindowLimiter(1, () => now);
    limit.take('backend'); expect(() => limit.take('backend')).toThrow('request limit');
    limit.take('other'); now = 60000; expect(() => limit.take('backend')).not.toThrow();
  });
});
