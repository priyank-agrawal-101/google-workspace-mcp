import { randomUUID, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { OAuth2Client, CodeChallengeMethod, type Credentials } from 'google-auth-library';
import type { Config } from '../config.js';
import { AppError } from '../errors.js';
import { googleError } from '../google/errors.js';
import { requestedScopes, supportsTool, type WriteTool, type ReadDocumentTool } from '../policy/write-policy.js';
import type { CredentialStore, StoredCredential } from './credential-store.js';

export interface AuthSession { namespace: string; accessToken: string; scopes: string[]; email?: string }
export interface AuthProvider {
  status(): Promise<Record<string, unknown>>;
  authorize(tool: WriteTool | ReadDocumentTool): Promise<AuthSession>;
}
export async function oauthClient(config: Config): Promise<OAuth2Client> {
  let clientId = config.clientId, clientSecret = config.clientSecret;
  if (config.clientSecretFile) {
    try {
      const raw = JSON.parse(await readFile(config.clientSecretFile, 'utf8')) as { installed?: { client_id?: string; client_secret?: string } };
      if (!raw.installed?.client_id || !raw.installed.client_secret) throw new Error();
      clientId = raw.installed.client_id; clientSecret = raw.installed.client_secret;
    } catch { throw new AppError('AUTH_REQUIRED', 'GOOGLE_CLIENT_SECRET_FILE must point to a readable Google Desktop app OAuth JSON file. Its contents are never printed.'); }
  }
  if (!clientId || !clientSecret) throw new AppError('AUTH_REQUIRED', 'Configure a Desktop app OAuth client file or GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET, then run npm run auth.');
  const client = new OAuth2Client({ clientId, clientSecret, redirectUri: config.redirectUri, forceRefreshOnFailure: false });
  client.transporter.defaults = { ...client.transporter.defaults, timeout: config.requestTimeoutMs, retry: false };
  return client;
}

export class GoogleAuth implements AuthProvider {
  private pending?: Promise<AuthSession>;
  constructor(private readonly config: Config, private readonly store: CredentialStore,
    private readonly factory: () => Promise<OAuth2Client> = () => oauthClient(config)) {}

  private async session(): Promise<AuthSession> {
    if (this.pending) return this.pending;
    this.pending = this.loadSession();
    try { return await this.pending; } finally { this.pending = undefined; }
  }
  private async loadSession(): Promise<AuthSession> {
    const stored = await this.store.load();
    if (!stored) throw new AppError('AUTH_REQUIRED', 'No Google account connected. Run npm run auth.');
    const client = await this.factory();
    client.setCredentials(stored.tokens);
    try {
      const access = await client.getAccessToken();
      if (!access.token) throw new AppError('AUTH_EXPIRED', 'No valid access token available. Reconnect Google.');
      // Persist refresh results before allowing any external write.
      const tokens: Credentials = { ...stored.tokens, ...client.credentials };
      if (tokens.access_token !== stored.tokens.access_token || tokens.expiry_date !== stored.tokens.expiry_date) {
        await this.store.save({ ...stored, tokens });
      }
      const info = await client.getTokenInfo(access.token);
      return { namespace: stored.namespace, accessToken: access.token, scopes: info.scopes,
        ...(info.email ? { email: info.email } : {}) };
    } catch (e) {
      if (e instanceof AppError) throw e;
      const err = googleError(e);
      if (err.code === 'INVALID_ARGUMENT') throw new AppError('AUTH_EXPIRED', 'Authorization cannot be refreshed. Reconnect Google.');
      throw err;
    }
  }
  async authorize(tool: WriteTool | ReadDocumentTool): Promise<AuthSession> {
    const session = await this.session();
    if (!supportsTool(session.scopes, tool)) throw new AppError('INSUFFICIENT_SCOPE', 'Reconnect Google with the scope required for this capability.');
    return session;
  }
  async status(): Promise<Record<string, unknown>> {
    const policies = { gmail_draft_enabled: this.config.draftEnabled, gmail_send_enabled: this.config.sendEnabled,
      docs_create_enabled: this.config.createEnabled, docs_replace_enabled: this.config.replaceEnabled,
      docs_append_enabled: this.config.appendEnabled, dry_run: this.config.dryRun };
    try {
      const session = await this.session();
      return { status: 'ok', connected: true, validation: 'validated', ...policies,
        ...(session.email ? { account_email: session.email } : {}), granted_scopes: session.scopes,
        missing_scopes: requestedScopes(this.config).filter(x => !session.scopes.includes(x)),
        capabilities: { gmail_create_draft: supportsTool(session.scopes, 'gmail_create_draft'),
          gmail_send_email: supportsTool(session.scopes, 'gmail_send_email'), gmail_send_draft: supportsTool(session.scopes, 'gmail_send_draft'), google_docs: supportsTool(session.scopes, 'google_docs_get_document_info') } };
    } catch (e) {
      const err = e instanceof AppError ? e : new AppError('AUTH_REQUIRED', 'Check Google setup.');
      return { status: 'ok', connected: false, validation: ['AUTH_REQUIRED', 'AUTH_EXPIRED'].includes(err.code) ? 'not_connected' : 'unavailable',
        ...policies, granted_scopes: [], missing_scopes: requestedScopes(this.config), code: err.code, next_step: err.message };
    }
  }
}

export function matchesState(expected: string, supplied: string): boolean {
  const a = Buffer.from(expected), b = Buffer.from(supplied);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function receiveCode(redirect: string, state: string, onReady: () => Promise<void>, timeoutMs = 180000): Promise<string> {
  const url = new URL(redirect);
  return new Promise((resolve, reject) => {
    let done = false;
    const finish = (error?: AppError, code?: string) => {
      if (done) return; done = true; clearTimeout(timer);
      server.close(); server.closeAllConnections();
      if (error) reject(error); else resolve(code!);
    };
    const server = createServer((req, res) => {
      const target = new URL(req.url ?? '/', redirect);
      if (req.method !== 'GET' || target.pathname !== url.pathname) { res.writeHead(404).end(); return; }
      if (!matchesState(state, target.searchParams.get('state') ?? '')) { res.writeHead(400).end('Invalid OAuth state.'); return; }
      const code = target.searchParams.get('code');
      if (!code || target.searchParams.has('error')) {
        res.writeHead(400).end('Authorization was not completed.');
        finish(new AppError('AUTH_REQUIRED', 'Google authorization was declined or incomplete.')); return;
      }
      res.writeHead(200, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' }).end('Authorization received. Return to the terminal.');
      finish(undefined, code);
    });
    const timer = setTimeout(() => finish(new AppError('AUTH_REQUIRED', 'Google authorization timed out. Run auth again.')), timeoutMs);
    server.on('error', () => finish(new AppError('AUTH_REQUIRED', 'Cannot open OAuth callback port. Check GOOGLE_REDIRECT_URI and port availability.')));
    server.listen(Number(url.port), '127.0.0.1', () => { void onReady().catch(() => finish(new AppError('AUTH_REQUIRED', 'Could not open consent flow.'))); });
  });
}

export async function login(config: Config, store: CredentialStore, showUrl: (url: string) => Promise<void>): Promise<void> {
  const client = await oauthClient(config);
  const pkce = await client.generateCodeVerifierAsync();
  const state = randomBytes(32).toString('base64url');
  const url = client.generateAuthUrl({ access_type: 'offline', prompt: 'consent', scope: requestedScopes(config),
    state, code_challenge: pkce.codeChallenge, code_challenge_method: CodeChallengeMethod.S256 });
  const code = await receiveCode(config.redirectUri, state, () => showUrl(url));
  try {
    const { tokens } = await client.getToken({ code, codeVerifier: pkce.codeVerifier, redirect_uri: config.redirectUri });
    if (!tokens.refresh_token) throw new AppError('AUTH_REQUIRED', 'Google did not issue a refresh token. Revoke previous consent and authorize again.');
    // New authorization gets a new namespace so prior account results cannot replay.
    const record: StoredCredential = { namespace: randomUUID(), tokens };
    await store.save(record);
  } catch (e) { if (e instanceof AppError) throw e; throw new AppError('AUTH_REQUIRED', 'Google token exchange failed. Check OAuth setup and retry authorization.'); }
}

export async function disconnect(config: Config, store: CredentialStore, factory: () => Promise<OAuth2Client> = () => oauthClient(config)) {
  const saved = await store.load();
  let revoked = !saved;
  try {
    const token = saved?.tokens.refresh_token || saved?.tokens.access_token;
    if (token) { await (await factory()).revokeToken(token); revoked = true; }
  } catch { /* Local deletion is still required. */ }
  await store.remove();
  return { status: 'disconnected', local_credentials_removed: true, revocation_confirmed: revoked,
    message: revoked ? 'Disconnected.' : 'Local credentials removed; revoke app access in your Google Account because online revocation was not confirmed.' };
}
