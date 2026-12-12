import { afterEach, describe, expect, it } from 'vitest';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { CredentialCipher, EncryptedCredentialStore } from '../../src/auth/encrypted-credential-store.js';
import { loadConfig } from '../../src/config.js';

const paths: string[] = [];
const record = { namespace: randomUUID(), tokens: { access_token: 'PRIVATE_ACCESS', refresh_token: 'PRIVATE_REFRESH', expiry_date: 12345 } };
afterEach(async () => { for (const path of paths.splice(0)) await rm(path, { recursive: true, force: true }); });
describe('encrypted cloud credentials', () => {
  it('round-trips with fresh authenticated nonces and rejects tampering/wrong keys', () => {
    const cipher = new CredentialCipher(randomBytes(32).toString('base64'));
    const a = cipher.encrypt(record), b = cipher.encrypt(record);
    expect(a.nonce).not.toBe(b.nonce); expect(a.ciphertext).not.toBe(b.ciphertext);
    expect(cipher.decrypt(a)).toEqual(record); expect(JSON.stringify(a)).not.toMatch(/PRIVATE_ACCESS|PRIVATE_REFRESH/);
    const tampered = { ...a, ciphertext: (a.ciphertext.startsWith('A') ? 'B' : 'A') + a.ciphertext.slice(1) };
    expect(() => cipher.decrypt(tampered)).toThrow('Encrypted credential');
    expect(() => new CredentialCipher(randomBytes(32).toString('base64')).decrypt(a)).toThrow();
    expect(() => cipher.decrypt({ ...a, version: 2 })).toThrow();
    expect(() => cipher.decrypt({ ...a, nonce: 'bad' })).toThrow();
    expect(() => new CredentialCipher('bad')).toThrow();
  });
  it('persists only ciphertext, serializes refresh writes, and survives reopening', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mcp-encrypted-')); paths.push(dir);
    const path = join(dir, 'credentials.enc.json'), key = randomBytes(32).toString('base64');
    const store = new EncryptedCredentialStore(path, key);
    expect(await store.load()).toBeNull();
    await Promise.all([store.save(record), store.save({ ...record, tokens: { ...record.tokens, access_token: 'LATEST_ACCESS' } })]);
    const reopened = new EncryptedCredentialStore(path, key);
    expect((await reopened.load())?.tokens.access_token).toBe('LATEST_ACCESS');
    expect((await reopened.load())?.namespace).toBe(record.namespace);
    const raw = await readFile(path, 'utf8'); expect(raw).not.toMatch(/PRIVATE_REFRESH|PRIVATE_ACCESS|LATEST_ACCESS/);
    if (process.platform !== 'win32') expect((await stat(path)).mode & 0o777).toBe(0o600);
    await reopened.remove(); expect(await store.load()).toBeNull(); await reopened.remove();
  });
  it('validates imported envelopes and fails rather than falling back to plaintext', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mcp-encrypted-')); paths.push(dir);
    const path = join(dir, 'credentials.enc.json'), key = randomBytes(32).toString('base64');
    const store = new EncryptedCredentialStore(path, key);
    await store.provision(new CredentialCipher(key).encrypt(record));
    expect(await store.load()).toEqual(record);
    await writeFile(path, JSON.stringify(record));
    await expect(store.load()).rejects.toMatchObject({ code: 'AUTH_REQUIRED' });
    await writeFile(path, 'x'.repeat(100001));
    await expect(store.load()).rejects.toMatchObject({ code: 'AUTH_REQUIRED' });
  });
});
describe('Railway startup configuration', () => {
  const env = { MCP_TRANSPORT: 'streamable-http', CREDENTIAL_STORE: 'encrypted-file',
    CREDENTIAL_ENCRYPTION_KEY: randomBytes(32).toString('base64'), MCP_PUBLIC_URL: 'https://mcp.example.com/mcp',
    MCP_AUTH_ISSUER: 'https://issuer.example.com/', MCP_AUTH_ALLOWED_CLIENT_IDS: 'backend' };
  it('uses injected PORT, secure defaults and the registered resource audience', () => {
    const config = loadConfig({ ...env, PORT: '4321', MCP_PORT: '3000', MCP_HOST: '0.0.0.0' });
    expect(config.http?.port).toBe(4321); expect(config.http?.host).toBe('0.0.0.0');
    expect(config.http?.audience).toBe(env.MCP_PUBLIC_URL); expect(config.dryRun).toBe(true);
    expect(config.http?.provisioningEnabled).toBe(false);
  });
  it('rejects insecure/missing settings and never includes their values in errors', () => {
    expect(() => loadConfig({ MCP_TRANSPORT: 'streamable-http' })).toThrow('CREDENTIAL_STORE');
    expect(() => loadConfig({ ...env, MCP_AUTH_ALLOWED_CLIENT_IDS: '' })).toThrow('MCP_AUTH_ALLOWED_CLIENT_IDS');
    expect(() => loadConfig({ ...env, PORT: '65536' })).toThrow('PORT');
    expect(() => loadConfig({ ...env, NODE_ENV: 'production', MCP_PUBLIC_URL: 'http://127.0.0.1:3000/mcp' })).toThrow('MCP_PUBLIC_URL');
    expect(() => loadConfig({ ...env, MCP_AUTH_AUDIENCE: 'wrong' })).toThrow('MCP_AUTH_AUDIENCE');
    expect(() => loadConfig({ ...env, CREDENTIAL_ENCRYPTION_KEY: 'PRIVATE_BAD_KEY' })).toThrow('CREDENTIAL_ENCRYPTION_KEY');
    expect(() => loadConfig({ ...env, CREDENTIAL_PROVISIONING_ENABLED: 'true', MCP_ADMIN_CLIENT_IDS: 'operator', EMAIL_SEND_ENABLED: 'true' })).toThrow('CREDENTIAL_PROVISIONING_ENABLED');
    expect(() => loadConfig({ ...env, CREDENTIAL_PROVISIONING_ENABLED: 'true', MCP_ADMIN_CLIENT_IDS: 'operator', DRY_RUN: 'false' })).toThrow();
  });
});
