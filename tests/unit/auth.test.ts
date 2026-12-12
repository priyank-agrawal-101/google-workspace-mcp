import { describe, expect, it, vi } from 'vitest';
import { OAuth2Client } from 'google-auth-library';
import { createServer } from 'node:net';
import { randomUUID } from 'node:crypto';
import { GoogleAuth, disconnect, matchesState, receiveCode, oauthClient } from '../../src/auth/oauth.js';
import type { CredentialStore, StoredCredential } from '../../src/auth/credential-store.js';
import { loadConfig } from '../../src/config.js';
import { COMPOSE_SCOPE, DOCS_SCOPE, SEND_SCOPE, requestedScopes, supportsTool } from '../../src/policy/write-policy.js';

function memoryStore(saved: StoredCredential | null) {
  return { load: vi.fn(async () => saved), save: vi.fn(async (record: StoredCredential) => { saved = record; }), remove: vi.fn(async () => { saved = null; }) } satisfies CredentialStore;
}
const config = loadConfig({ GOOGLE_CLIENT_ID: 'test-id', GOOGLE_CLIENT_SECRET: 'NOT-A-REAL-SECRET' });
describe('OAuth lifecycle without real credentials', () => {
  it('reports absent credentials honestly and requests minimal capability scopes', async () => {
    const auth = new GoogleAuth(config, memoryStore(null));
    expect(await auth.status()).toMatchObject({ connected: false, validation: 'not_connected', code: 'AUTH_REQUIRED' });
    expect(requestedScopes({ ...config, sendEnabled: true })).toEqual([SEND_SCOPE, DOCS_SCOPE]);
    expect(requestedScopes({ ...config, sendEnabled: true, draftEnabled: true })).toEqual([COMPOSE_SCOPE, DOCS_SCOPE]);
    expect(supportsTool([SEND_SCOPE], 'gmail_create_draft')).toBe(false);
    expect(supportsTool([COMPOSE_SCOPE], 'gmail_send_email')).toBe(true);
  });
  it('refreshes, validates, securely saves updates and never returns tokens', async () => {
    const store = memoryStore({ namespace: randomUUID(), tokens: { access_token: 'OLD', refresh_token: 'PRIVATE_REFRESH', expiry_date: 1 } });
    const client = new OAuth2Client();
    vi.spyOn(client, 'getAccessToken').mockImplementation(async () => {
      client.setCredentials({ ...client.credentials, access_token: 'PRIVATE_ACCESS', expiry_date: Date.now() + 3600000 }); return { token: 'PRIVATE_ACCESS' };
    });
    vi.spyOn(client, 'getTokenInfo').mockResolvedValue({ aud: 'test-id', expiry_date: Date.now() + 3600000, scopes: [COMPOSE_SCOPE, DOCS_SCOPE], email: 'test@example.com' });
    const auth = new GoogleAuth(config, store, async () => client);
    const result = await auth.status();
    expect(result).toMatchObject({ connected: true, validation: 'validated', account_email: 'test@example.com' });
    expect(store.save).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(result)).not.toMatch(/PRIVATE_ACCESS|PRIVATE_REFRESH/);
  });
  it('does not treat stored token as proof of validity; normalizes invalid refresh', async () => {
    const store = memoryStore({ namespace: randomUUID(), tokens: { refresh_token: 'PRIVATE' } });
    const client = new OAuth2Client();
    vi.spyOn(client, 'getAccessToken').mockRejectedValue({ response: { status: 400, data: { error: 'invalid_grant', secret: 'PRIVATE' } } });
    const result = await new GoogleAuth(config, store, async () => client).status();
    expect(result).toMatchObject({ connected: false, code: 'AUTH_EXPIRED' }); expect(JSON.stringify(result)).not.toContain('PRIVATE');
  });
  it('blocks unsupported scopes and coalesces simultaneous refresh work', async () => {
    const store = memoryStore({ namespace: randomUUID(), tokens: { access_token: 'PRIVATE' } });
    const client = new OAuth2Client();
    const refresh = vi.spyOn(client, 'getAccessToken').mockImplementation(async () => ({ token: 'PRIVATE' }));
    vi.spyOn(client, 'getTokenInfo').mockResolvedValue({ aud: 'test-id', expiry_date: Date.now() + 10000, scopes: [SEND_SCOPE] });
    const auth = new GoogleAuth(config, store, async () => client);
    await Promise.all([auth.authorize('gmail_send_email'), auth.authorize('gmail_send_email')]);
    expect(refresh).toHaveBeenCalledTimes(1);
    await expect(auth.authorize('gmail_create_draft')).rejects.toMatchObject({ code: 'INSUFFICIENT_SCOPE' });
  });
  it('removes credentials even when online revocation fails', async () => {
    const store = memoryStore({ namespace: randomUUID(), tokens: { refresh_token: 'PRIVATE' } });
    const client = new OAuth2Client(); vi.spyOn(client, 'revokeToken').mockRejectedValue(new Error('PRIVATE'));
    expect(await disconnect(config, store, async () => client)).toMatchObject({ local_credentials_removed: true, revocation_confirmed: false });
    expect(await store.load()).toBeNull();
  });
  it('requires configured Desktop application credentials and does not echo secrets', async () => {
    await expect(oauthClient(loadConfig({}))).rejects.toMatchObject({ code: 'AUTH_REQUIRED' });
    await expect(oauthClient(loadConfig({ GOOGLE_CLIENT_SECRET_FILE: '/no-such-secret-file' }))).rejects.toMatchObject({ code: 'AUTH_REQUIRED' });
    const client = await oauthClient(config);
    expect(client.transporter.defaults.retry).toBe(false); expect(client.transporter.defaults.timeout).toBe(config.requestTimeoutMs);
  });
  it('compares state exactly, including length', () => {
    expect(matchesState('state', 'state')).toBe(true); expect(matchesState('state', 'states')).toBe(false); expect(matchesState('state', 'wrong')).toBe(false);
  });
});

async function freePort() {
  const server = createServer();
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  await new Promise<void>((resolve, reject) => server.close(e => e ? reject(e) : resolve()));
  return port;
}
describe('local OAuth callback', () => {
  it('rejects mismatched state without consuming the valid callback', async () => {
    const redirect = `http://127.0.0.1:${await freePort()}/oauth2callback`;
    const code = await receiveCode(redirect, 'expected', async () => {
      expect((await fetch(redirect + '?state=wrong&code=bad')).status).toBe(400);
      expect((await fetch(redirect + '?state=expected&code=TEST_CODE')).status).toBe(200);
    }, 2000);
    expect(code).toBe('TEST_CODE');
  });
  it('cleans up after callback timeout or user decline', async () => {
    let port = await freePort();
    await expect(receiveCode(`http://127.0.0.1:${port}/oauth2callback`, 'expected', async () => {}, 30)).rejects.toMatchObject({ code: 'AUTH_REQUIRED' });
    port = await freePort(); const redirect = `http://127.0.0.1:${port}/oauth2callback`;
    await expect(receiveCode(redirect, 'expected', async () => {
      await fetch(redirect + '?state=expected&error=access_denied');
    }, 2000)).rejects.toMatchObject({ code: 'AUTH_REQUIRED' });
  });
});
