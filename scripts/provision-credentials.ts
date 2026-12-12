import { KeyringCredentialStore } from '../src/auth/credential-store.js';
import { CredentialCipher } from '../src/auth/encrypted-credential-store.js';
import { loadConfig } from '../src/config.js';
import { loadEnvironment } from '../src/environment.js';

loadEnvironment();
try {
  if (process.env.MCP_PROVISION_CONFIRMED !== 'true') throw new Error();
  const remote = new URL(process.env.MCP_REMOTE_URL ?? '');
  if (remote.protocol !== 'https:' || remote.pathname !== '/mcp' || remote.username || remote.password || remote.search || remote.hash) throw new Error();
  const key = process.env.CREDENTIAL_ENCRYPTION_KEY;
  if (!key) throw new Error();
  const cipher = new CredentialCipher(key);
  // Always read the locally authorized OS keyring; the cloud store is the destination.
  const local = loadConfig({ ...process.env, MCP_TRANSPORT: 'stdio', CREDENTIAL_STORE: 'keyring' });
  const record = await new KeyringCredentialStore(local.keyringAccount).load();
  if (!record?.tokens.refresh_token) throw new Error();
  let token = process.env.MCP_ADMIN_TOKEN || process.env.MCP_OPERATOR_ACCESS_TOKEN;
  if (!token) {
    const tokenUrl = new URL(process.env.MCP_OPERATOR_TOKEN_URL ?? '');
    if (tokenUrl.protocol !== 'https:' || tokenUrl.username || tokenUrl.password || tokenUrl.search || tokenUrl.hash) throw new Error();
    if (!process.env.MCP_OPERATOR_CLIENT_ID || !process.env.MCP_OPERATOR_CLIENT_SECRET) throw new Error();
    const response = await fetch(tokenUrl, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({
        grant_type: 'client_credentials', client_id: process.env.MCP_OPERATOR_CLIENT_ID,
        client_secret: process.env.MCP_OPERATOR_CLIENT_SECRET, audience: remote.toString(), scope: 'mcp:admin:credentials',
      }) });
    if (!response.ok) throw new Error();
    const value = await response.json() as { access_token?: string };
    token = value.access_token;
  }
  if (!token || /[\r\n]/.test(token)) throw new Error();
  const response = await fetch(new URL('/admin/credentials', remote), { method: 'POST', redirect: 'error',
    signal: AbortSignal.timeout(20000), headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(cipher.encrypt(record)) });
  if (!response.ok) throw new Error();
  process.stdout.write('Encrypted Google credentials provisioned. Disable CREDENTIAL_PROVISIONING_ENABLED on Railway and reconnect clients.\n');
} catch {
  process.stderr.write('Provisioning failed or is not confirmed. Check the HTTPS endpoint, admin authorization, encryption key and local keyring. No token values or provider responses are printed.\n');
  process.exitCode = 1;
}
