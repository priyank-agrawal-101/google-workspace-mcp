import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import { loadConfig } from '../../src/config.js';
import { startHttpServer } from '../../src/http/server.js';
import { JwtVerifier } from '../../src/http/authorization.js';
import { CredentialCipher } from '../../src/auth/encrypted-credential-store.js';
import { COMPOSE_SCOPE, DOCS_SCOPE } from '../../src/policy/write-policy.js';
import { createLogger } from '../../src/logger.js';

const cleanup: (() => Promise<unknown>)[] = [];
let pair: Awaited<ReturnType<typeof generateKeyPair>>;
beforeAll(async () => { pair = await generateKeyPair('RS256'); });
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });

async function setup(env: Record<string, string> = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'mcp-http-')); cleanup.push(() => rm(dir, { recursive: true, force: true }));
  const key = randomBytes(32).toString('base64');
  const config = loadConfig({ MCP_TRANSPORT: 'streamable-http', CREDENTIAL_STORE: 'encrypted-file',
    CREDENTIAL_ENCRYPTION_KEY: key, APP_DATA_DIR: dir, MCP_PUBLIC_URL: 'http://127.0.0.1:3000/mcp',
    MCP_AUTH_ISSUER: 'https://issuer.example.com/', MCP_AUTH_ALLOWED_CLIENT_IDS: 'backend',
    MCP_ADMIN_CLIENT_IDS: 'operator', LOG_LEVEL: 'silent', ...env });
  config.http!.port = 0;
  const verifier = new JwtVerifier(config.http!, createLocalJWKSet({ keys: [{ ...await exportJWK(pair.publicKey), kid: 'test', alg: 'RS256' }] }));
  const auth = { status: vi.fn(async () => ({ status: 'ok', connected: false })),
    authorize: vi.fn(async () => ({ namespace: 'fake-account', accessToken: 'FAKE-NOT-GOOGLE', scopes: [COMPOSE_SCOPE, DOCS_SCOPE] })) };
  const api = { createDocument: vi.fn(async () => ({ status: 'created', document_id: 'ID' })),
    readDocument: vi.fn(async () => ({ document_id: 'ID', document_title: 'Test', document_url: 'url', tabs: [], revision_id: 'rev', text: 'old\n', end_index: 4, replaceable: true })),
    replaceText: vi.fn(async () => ({ status: 'replaced' })), sendEmail: vi.fn(async () => ({ status: 'sent', message_id: 'fake-message' })),
    sendDraft: vi.fn(async () => ({status:'sent',message_id:'message-1',draft_id:'draft-1',sent_saved_draft:true})), createDraft: vi.fn(async () => ({ status: 'draft_created', draft_id: 'fake-draft' })),
    getDocument: vi.fn(async () => ({ document_id: 'ID', document_title: 'Test', document_url: 'url', tabs: [] })),
    appendText: vi.fn(async () => ({ status: 'appended' })) };
  let logs = '';
  const log = createLogger('info', text => { logs += text; });
  const handle = await startHttpServer(config, { verifier, auth, api, log }); cleanup.push(() => handle.close());
  const address = handle.server.address();
  const url = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
  const token = async (client = 'backend', scope = 'mcp:read') => new SignJWT({ client_id: client, scope })
    .setProtectedHeader({ alg: 'RS256', kid: 'test' }).setIssuer(config.http!.issuer).setAudience(config.http!.audience)
    .setSubject(client + '@clients').setIssuedAt().setExpirationTime('5m').sign(pair.privateKey);
  const connect = async (scope = 'mcp:read', name = 'backend') => {
    const client = new Client({ name: 'http-test-client', version: '1.0.0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(url + '/mcp'), {
      requestInit: { headers: { Authorization: `Bearer ${await token(name, scope)}` } } }));
    cleanup.push(() => client.close()); return client;
  };
  return { dir, key, config, handle, url, token, connect, auth, api, verifier, logs: () => logs };
}

describe('authenticated HTTP with no real Google calls', () => {
  it('serves minimal health/metadata, denies unauthenticated requests and bad hosts/origins', async () => {
    const { url, auth } = await setup();
    expect((await fetch(url + '/healthz')).status).toBe(200);
    expect((await fetch(url + '/readyz')).status).toBe(200); expect(auth.authorize).not.toHaveBeenCalled();
    const metadata = await (await fetch(url + '/.well-known/oauth-protected-resource/mcp')).json() as { resource: string };
    expect(metadata.resource).toBe('http://127.0.0.1:3000/mcp');
    const unauth = await fetch(url + '/mcp', { method: 'POST', body: '{}' });
    expect(unauth.status).toBe(401); expect(unauth.headers.get('www-authenticate')).toContain('resource_metadata');
    const badHost = await new Promise<number | undefined>((resolve, reject) => {
      const req = httpRequest(url + '/mcp', { method: 'POST', headers: { Host: 'evil.example' } }, res => { res.resume(); resolve(res.statusCode); });
      req.on('error', reject); req.end('{}');
    });
    expect(badHost).toBe(403);
    expect((await fetch(url + '/mcp', { method: 'POST', headers: { Origin: 'https://evil.example' }, body: '{}' })).status).toBe(403);
    expect((await fetch(url + '/admin/credentials', { method: 'POST', body: '{}' })).status).toBe(404);
  });
  it('discovers all tools and permits read-scope previews without Google access', async () => {
    const { connect, auth, api } = await setup();
    const client = await connect(); expect((await client.listTools()).tools).toHaveLength(10);
    const result = await client.callTool({ name: 'gmail_send_email', arguments: { to: ['test@example.com'], subject: 'Test', body: 'PRIVATE BODY', dry_run: true } });
    expect(result.structuredContent).toMatchObject({ status: 'dry_run' });
    expect(auth.authorize).not.toHaveBeenCalled(); expect(api.sendEmail).not.toHaveBeenCalled();
    await client.close();
    const another = await connect(); expect((await another.listTools()).tools).toHaveLength(10);
  });
  it('requires write scope and preserves confirmation, idempotency and current policies', async () => {
    const { connect, api } = await setup({ DRY_RUN: 'false', EMAIL_SEND_ENABLED: 'true', EMAIL_ALLOWED_RECIPIENT_ADDRESSES: 'test@example.com' });
    const read = await connect();
    const args = { to: ['test@example.com'], subject: 'Test', body: 'PRIVATE BODY', confirm_send: true, idempotency_key: 'one' };
    const denied = await read.callTool({ name: 'gmail_send_email', arguments: args });
    expect(denied.isError).toBe(true); expect((denied.structuredContent as Record<string, unknown>)?.code).toBe('PERMISSION_DENIED');
    const writer = await connect('mcp:read mcp:write:gmail');
    const missing = await writer.callTool({ name: 'gmail_send_email', arguments: { ...args, confirm_send: false } });
    expect((missing.structuredContent as Record<string, unknown>)?.code).toBe('CONFIRMATION_REQUIRED');
    expect((await writer.callTool({ name: 'gmail_send_email', arguments: args })).structuredContent).toMatchObject({ status: 'sent' });
    expect((await writer.callTool({ name: 'gmail_send_email', arguments: args })).structuredContent).toMatchObject({ idempotency_replayed: true });
    expect(api.sendEmail).toHaveBeenCalledTimes(1);
  });
  it('protects new Docs tools at the HTTP scope boundary', async () => {
    const { connect, auth, api } = await setup({ DRY_RUN: 'false', DOCS_CREATE_ENABLED: 'true',
      DOCS_REPLACE_ENABLED: 'true', DOCS_ALLOWED_DOCUMENT_TITLES: 'Groww 2026-W48', DOCS_ALLOWED_DOCUMENT_IDS: 'ID' });
    const reader = await connect();
    const create = { title: 'Groww 2026-W48', confirm_create: true, idempotency_key: 'create' };
    expect((await reader.callTool({ name: 'google_docs_create_document', arguments: { ...create, dry_run: true } })).structuredContent)
      .toMatchObject({ status: 'dry_run' });
    expect(auth.authorize).not.toHaveBeenCalled();
    expect((await reader.callTool({ name: 'google_docs_create_document', arguments: create })).structuredContent)
      .toMatchObject({ code: 'PERMISSION_DENIED' });
    const writer = await connect('mcp:read mcp:write:docs');
    expect((await writer.callTool({ name: 'google_docs_create_document', arguments: create })).structuredContent)
      .toMatchObject({ status: 'created' });
    expect(api.createDocument).toHaveBeenCalledTimes(1);
    expect((await reader.callTool({ name: 'google_docs_read_document', arguments: { document_id: 'ID' } })).structuredContent)
      .toMatchObject({ status: 'ok', layout_verified: false, recipient_access_verified: false });
    const replace = { document_id: 'ID', text: 'Pulse', required_revision_id: 'rev', confirm_replace: true, idempotency_key: 'replace' };
    expect((await reader.callTool({ name: 'google_docs_replace_text', arguments: replace })).structuredContent)
      .toMatchObject({ code: 'PERMISSION_DENIED' });
    expect((await writer.callTool({ name: 'google_docs_replace_text', arguments: replace })).structuredContent)
      .toMatchObject({ status: 'replaced' });
    expect(api.replaceText).toHaveBeenCalledTimes(1); expect(api.sendEmail).not.toHaveBeenCalled();
  });
  it('isolates admin provisioning and persists only authenticated ciphertext', async () => {
    const { url, token, dir, key } = await setup({ CREDENTIAL_PROVISIONING_ENABLED: 'true' });
    const record = { namespace: randomUUID(), tokens: { access_token: 'PRIVATE_ACCESS', refresh_token: 'PRIVATE_REFRESH' } };
    const envelope = new CredentialCipher(key).encrypt(record);
    const request = async (name: string, scope: string, body: unknown) => fetch(url + '/admin/credentials', { method: 'POST', headers: {
      Authorization: `Bearer ${await token(name, scope)}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    expect((await request('backend', 'mcp:admin:credentials', envelope)).status).toBe(403);
    expect((await request('operator', 'mcp:read', envelope)).status).toBe(403);
    expect((await request('operator', 'mcp:admin:credentials', { ...envelope, version: 2 })).status).toBe(400);
    expect((await request('operator', 'mcp:admin:credentials', envelope)).status).toBe(200);
    const raw = await readFile(join(dir, 'google-credentials.enc.json'), 'utf8');
    expect(raw).not.toMatch(/PRIVATE_ACCESS|PRIVATE_REFRESH/);
    expect(new CredentialCipher(key).decrypt(JSON.parse(raw))).toEqual(record);
    expect((await fetch(url + '/mcp', { method: 'POST', headers: { Authorization: `Bearer ${await token('operator', 'mcp:read')}` }, body: '{}' })).status).toBe(403);
  });
  it('rejects oversized HTTP bodies before tool execution', async () => {
    const { url, token, api } = await setup({ MCP_MAX_BODY_BYTES: '128' });
    const response = await fetch(url + '/mcp', { method: 'POST', headers: {
      Authorization: `Bearer ${await token()}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ data: 'x'.repeat(500) }) });
    expect(response.status).toBe(413); expect(api.sendEmail).not.toHaveBeenCalled();
  });
  it('supports older stateless initialize requests without relaxing auth', async () => {
    const { url, token } = await setup();
    const response = await fetch(url + '/mcp', { method: 'POST', headers: {
      Authorization: `Bearer ${await token()}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
    }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {
      protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'legacy-test', version: '1.0.0' },
    } }) });
    expect(response.status).toBe(200);
    const text = await response.text(); expect(text).toContain('2025-11-25'); expect(text).toContain('google-workspace-mcp');
  });
  it('streams SSE results through the Node bridge and keeps logs content-free', async () => {
    const { url, token, logs } = await setup({ MCP_RESPONSE_MODE: 'sse' });
    const bearer = await token(); const types: string[] = [];
    const client = new Client({ name: 'sse-test', version: '1.0.0' }); cleanup.push(() => client.close());
    await client.connect(new StreamableHTTPClientTransport(new URL(url + '/mcp'), { requestInit: { headers: { Authorization: `Bearer ${bearer}` } },
      fetch: async (input, init) => { const response = await fetch(input, init); types.push(response.headers.get('content-type') ?? ''); return response; } }));
    expect((await client.listTools()).tools).toHaveLength(10);
    await client.callTool({ name: 'gmail_send_email', arguments: { to: ['test@example.com'], subject: 'Test', body: 'PRIVATE_STREAM_BODY', dry_run: true } });
    expect(types.some(x => x.startsWith('text/event-stream'))).toBe(true);
    expect(logs()).not.toContain(bearer); expect(logs()).not.toContain('PRIVATE_STREAM_BODY');
  });
  it('preserves operation results after recreating the HTTP application', async () => {
    const { connect, handle, config, verifier, auth, api, token } = await setup({ DRY_RUN: 'false', EMAIL_SEND_ENABLED: 'true', EMAIL_ALLOWED_RECIPIENT_ADDRESSES: 'test@example.com' });
    const first = await connect('mcp:read mcp:write:gmail');
    const args = { to: ['test@example.com'], subject: 'Restart', body: 'Fake only', confirm_send: true, idempotency_key: 'restart-key' };
    expect((await first.callTool({ name: 'gmail_send_email', arguments: args })).structuredContent).toMatchObject({ status: 'sent' });
    await first.close(); expect(await handle.close()).toBe(true);
    const reopened = await startHttpServer(config, { verifier, auth, api }); cleanup.push(() => reopened.close());
    const address = reopened.server.address();
    const url = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}/mcp`;
    const second = new Client({ name: 'restart-test', version: '1.0.0' }); cleanup.push(() => second.close());
    await second.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { Authorization: `Bearer ${await token('backend', 'mcp:read mcp:write:gmail')}` } } }));
    expect((await second.callTool({ name: 'gmail_send_email', arguments: args })).structuredContent).toMatchObject({ idempotency_replayed: true });
    expect(api.sendEmail).toHaveBeenCalledTimes(1);
  });
});
