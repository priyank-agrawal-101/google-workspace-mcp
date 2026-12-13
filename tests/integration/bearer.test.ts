import { describe, expect, it } from 'vitest';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { loadConfig } from '../../src/config.js';
import { startHttpServer } from '../../src/http/server.js';
import { BearerVerifier } from '../../src/http/authorization.js';
import { CredentialCipher } from '../../src/auth/encrypted-credential-store.js';

const backend = randomBytes(32).toString('base64url'), admin = randomBytes(32).toString('base64url');
const env = { MCP_TRANSPORT: 'streamable-http', MCP_AUTH_MODE: 'bearer', MCP_BEARER_TOKEN: backend,
  MCP_ADMIN_TOKEN: admin, CREDENTIAL_STORE: 'encrypted-file', CREDENTIAL_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
  MCP_PUBLIC_URL: 'http://127.0.0.1:3000/mcp', LOG_LEVEL: 'silent' };
describe('protected single-backend mode', () => {
  it('requires a strong token without requiring an OAuth issuer or client IDs', () => {
    const config = loadConfig(env);
    expect(config.http?.issuer).toBe(''); expect(config.http?.jwksUrl).toBe('');
    expect(config.http?.bearerScopes).toEqual(['mcp:read']);
    expect(() => loadConfig({ ...env, MCP_BEARER_TOKEN: '' })).toThrow('MCP_BEARER_TOKEN');
    expect(() => loadConfig({ ...env, MCP_BEARER_TOKEN: 'short' })).toThrow();
    expect(() => loadConfig({ ...env, MCP_ADMIN_TOKEN: backend })).toThrow('MCP_ADMIN_TOKEN');
    expect(() => loadConfig({ ...env, MCP_BEARER_SCOPES: 'mcp:admin:credentials' })).toThrow('MCP_BEARER_SCOPES');
    expect(() => loadConfig({ ...env, MCP_ADMIN_TOKEN: '', CREDENTIAL_PROVISIONING_ENABLED: 'true' })).toThrow();
  });
  it('verifies exact secrets and isolates the backend from operator permissions', async () => {
    const verifier = new BearerVerifier(loadConfig(env).http!);
    expect((await verifier.verify(`Bearer ${backend}`)).scopes).toEqual(['mcp:read']);
    expect((await verifier.verify(`Bearer ${admin}`)).scopes).toEqual(['mcp:admin:credentials']);
    await expect(verifier.verify(undefined)).rejects.toMatchObject({ status: 401 });
    await expect(verifier.verify(`Bearer ${randomBytes(32).toString('base64url')}`)).rejects.toMatchObject({ status: 401 });
    await expect(verifier.verify(`Bearer ${backend}\n`)).rejects.toMatchObject({ status: 401 });
  });
  it('serves authenticated discovery/previews and admin provisioning with no Google calls', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mcp-bearer-'));
    const config = loadConfig({ ...env, APP_DATA_DIR: dir, CREDENTIAL_PROVISIONING_ENABLED: 'true' }); config.http!.port = 0;
    const handle = await startHttpServer(config, { auth: { status: async () => ({ status: 'ok', connected: false }),
      authorize: async () => { throw new Error('No Google access expected'); } } });
    const address = handle.server.address(); const url = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
    const client = new Client({ name: 'bearer-test', version: '1.0.0' });
    try {
      const denied = await fetch(url + '/mcp', { method: 'POST', body: '{}' });
      expect(denied.status).toBe(401); expect(denied.headers.get('www-authenticate')).toBe('Bearer realm="google-workspace-mcp"');
      expect((await fetch(url + '/.well-known/oauth-protected-resource/mcp')).status).toBe(404);
      await client.connect(new StreamableHTTPClientTransport(new URL(url + '/mcp'), { requestInit: { headers: { Authorization: `Bearer ${backend}` } } }));
      expect((await client.listTools()).tools).toHaveLength(10);
      expect((await client.callTool({ name: 'gmail_send_email', arguments: { to: ['test@example.com'], subject: 'Preview', body: 'Test', dry_run: true } })).structuredContent).toMatchObject({ status: 'dry_run' });
      const record = { namespace: randomUUID(), tokens: { refresh_token: 'FAKE_REFRESH' } };
      const body = JSON.stringify(new CredentialCipher(config.encryptionKey!).encrypt(record));
      const request = (token: string) => fetch(url + '/admin/credentials', { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body });
      expect((await request(backend)).status).toBe(403); expect((await request(admin)).status).toBe(200);
      expect((await fetch(url + '/mcp', { method: 'POST', headers: { Authorization: `Bearer ${admin}` }, body: '{}' })).status).toBe(403);
    } finally { await client.close(); await handle.close(); await rm(dir, { recursive: true, force: true }); }
  });
});
