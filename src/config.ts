import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { AppError } from './errors.js';
import { validateAddress } from './address.js';

export interface Config {
  transport: 'stdio' | 'streamable-http';
  credentialStore: 'keyring' | 'encrypted-file';
  credentialPath: string;
  encryptionKey?: string;
  http?: HttpConfig;
  dryRun: boolean;
  draftEnabled: boolean;
  sendEnabled: boolean;
  appendEnabled: boolean;
  createEnabled: boolean;
  replaceEnabled: boolean;
  allowedDocumentTitles: string[];
  allowedAddresses: string[];
  allowedDomains: string[];
  allowedDocuments: string[];
  maxSendsPerHour: number;
  maxRecipients: number;
  maxSubjectBytes: number;
  maxBodyBytes: number;
  maxAppendCharacters: number;
  requestTimeoutMs: number;
  dataDir: string;
  sqlitePath: string;
  logLevel: 'info' | 'error' | 'silent';
  clientId?: string;
  clientSecret?: string;
  clientSecretFile?: string;
  redirectUri: string;
  keyringAccount: string;
}

export interface HttpConfig {
  authMode: 'oauth' | 'bearer';
  bearerToken?: string;
  adminToken?: string;
  bearerScopes: string[];
  host: string;
  port: number;
  publicUrl: string;
  issuer: string;
  audience: string;
  jwksUrl: string;
  clientIds: string[];
  adminClientIds: string[];
  allowedOrigins: string[];
  provisioningEnabled: boolean;
  maxBodyBytes: number;
  maxRequestsPerMinute: number;
  shutdownMs: number;
  responseMode: 'auto' | 'sse' | 'json';
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const invalid = (key: string): never => { throw new AppError('INVALID_ARGUMENT', `Invalid configuration: ${key}.`); };
  const bool = (key: string, fallback: boolean) => {
    if (env[key] === undefined || env[key] === '') return fallback;
    if (env[key] === 'true') return true;
    if (env[key] === 'false') return false;
    return invalid(key);
  };
  const number = (key: string, fallback: number) => {
    const raw = env[key];
    if (raw === undefined || raw === '') return fallback;
    if (!/^\d+$/.test(raw)) return invalid(key);
    const result = Number(raw);
    if (!Number.isSafeInteger(result) || result <= 0 || result > 100_000_000) return invalid(key);
    return result;
  };
  const list = (key: string) => (env[key] ?? '').split(',').map(x => x.trim()).filter(Boolean);
  const transport = env.MCP_TRANSPORT || 'stdio';
  if (transport !== 'stdio' && transport !== 'streamable-http') invalid('MCP_TRANSPORT');
  const credentialStore = env.CREDENTIAL_STORE || 'keyring';
  if (credentialStore !== 'keyring' && credentialStore !== 'encrypted-file') invalid('CREDENTIAL_STORE');
  const base = process.platform === 'darwin'
    ? join(homedir(), 'Library', 'Application Support')
    : process.platform === 'win32'
      ? (env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'))
      : (env.XDG_DATA_HOME || join(homedir(), '.local', 'share'));
  const dataDir = env.APP_DATA_DIR || join(base, 'google-workspace-mcp');
  const sqlitePath = env.SQLITE_PATH || join(dataDir, 'operations.sqlite');
  const credentialPath = env.GOOGLE_CREDENTIAL_PATH || join(dataDir, 'google-credentials.enc.json');
  if (!isAbsolute(dataDir)) invalid('APP_DATA_DIR (use an absolute path)');
  if (!isAbsolute(sqlitePath)) invalid('SQLITE_PATH (use an absolute path)');
  if (!isAbsolute(credentialPath)) invalid('GOOGLE_CREDENTIAL_PATH (use an absolute path)');
  if (resolve(credentialPath) === resolve(sqlitePath)) invalid('GOOGLE_CREDENTIAL_PATH (must differ from SQLITE_PATH)');
  const encryptionKey = env.CREDENTIAL_ENCRYPTION_KEY;
  if (credentialStore === 'encrypted-file' && (!encryptionKey || !/^[A-Za-z0-9+/]{43}=$/.test(encryptionKey) || Buffer.from(encryptionKey, 'base64').length !== 32 || Buffer.from(encryptionKey, 'base64').toString('base64') !== encryptionKey)) invalid('CREDENTIAL_ENCRYPTION_KEY (32 bytes in canonical base64)');
  const domains = list('EMAIL_ALLOWED_RECIPIENT_DOMAINS').map(x => x.toLowerCase());
  if (domains.some(x => x.length > 253 || x.split('.').some(label => label.length > 63) || !/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,63}$/.test(x))) invalid('EMAIL_ALLOWED_RECIPIENT_DOMAINS');
  const addresses = list('EMAIL_ALLOWED_RECIPIENT_ADDRESSES');
  let normalizedAddresses: string[];
  try { normalizedAddresses = addresses.map(validateAddress); } catch { invalid('EMAIL_ALLOWED_RECIPIENT_ADDRESSES'); }
  const documents = list('DOCS_ALLOWED_DOCUMENT_IDS');
  if (documents.some(x => !/^[A-Za-z0-9_-]+$/.test(x))) invalid('DOCS_ALLOWED_DOCUMENT_IDS');
  const logLevel = env.LOG_LEVEL || 'info';
  if (!['info', 'error', 'silent'].includes(logLevel)) invalid('LOG_LEVEL');
  const redirectUri = env.GOOGLE_REDIRECT_URI || 'http://127.0.0.1:53682/oauth2callback';
  try {
    const url = new URL(redirectUri);
    if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port || url.username || url.password || url.search || url.hash) invalid('GOOGLE_REDIRECT_URI');
  } catch { invalid('GOOGLE_REDIRECT_URI'); }
  let http: HttpConfig | undefined;
  if (transport === 'streamable-http') {
    if (credentialStore !== 'encrypted-file') invalid('CREDENTIAL_STORE (HTTP requires encrypted-file)');
    const urlValue = (key: string, fallback?: string) => {
      const value = env[key] || fallback;
      try {
        if (!value) return invalid(key);
        const url = new URL(value);
        const localTest = env.NODE_ENV !== 'production' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
        if ((url.protocol !== 'https:' && !(localTest && url.protocol === 'http:')) || url.username || url.password || url.hash || url.search) return invalid(key);
        return url.toString();
      } catch { return invalid(key); }
    };
    const publicUrl = urlValue('MCP_PUBLIC_URL');
    if (new URL(publicUrl).pathname !== '/mcp') invalid('MCP_PUBLIC_URL (must end in /mcp)');
    const authMode = env.MCP_AUTH_MODE || 'oauth';
    if (authMode !== 'oauth' && authMode !== 'bearer') invalid('MCP_AUTH_MODE');
    const strongToken = (key: string, required: boolean) => {
      const value = env[key];
      if (!value && !required) return undefined;
      if (!value || !/^[A-Za-z0-9_-]{43}$/.test(value) || Buffer.from(value, 'base64url').length !== 32 || Buffer.from(value, 'base64url').toString('base64url') !== value) return invalid(key+' (32 random bytes in canonical base64url)');
      return value;
    };
    const bearerToken = authMode === 'bearer' ? strongToken('MCP_BEARER_TOKEN', true) : undefined;
    const adminToken = authMode === 'bearer' ? strongToken('MCP_ADMIN_TOKEN', false) : undefined;
    if (adminToken && adminToken === bearerToken) invalid('MCP_ADMIN_TOKEN (must differ from MCP_BEARER_TOKEN)');
    const bearerScopes = (env.MCP_BEARER_SCOPES || 'mcp:read').split(/[,\s]+/).filter(Boolean);
    if (bearerScopes.some(x => !['mcp:read','mcp:write:docs','mcp:write:gmail'].includes(x))) invalid('MCP_BEARER_SCOPES');
    const issuer = authMode === 'oauth' ? urlValue('MCP_AUTH_ISSUER') : '';
    const audience = env.MCP_AUTH_AUDIENCE || publicUrl;
    if (audience !== publicUrl) invalid('MCP_AUTH_AUDIENCE (must match MCP_PUBLIC_URL)');
    const clientIds = authMode === 'bearer' ? ['trusted-backend'] : list('MCP_AUTH_ALLOWED_CLIENT_IDS');
    const adminClientIds = authMode === 'bearer' ? (adminToken ? ['credential-operator'] : []) : list('MCP_ADMIN_CLIENT_IDS');
    if (!clientIds.length) invalid('MCP_AUTH_ALLOWED_CLIENT_IDS');
    if ([...clientIds, ...adminClientIds].some(x => x.length > 200 || !/^[A-Za-z0-9._:@-]+$/.test(x))) invalid('MCP client IDs');
    const provisioningEnabled = bool('CREDENTIAL_PROVISIONING_ENABLED', false);
    if (provisioningEnabled && (!adminClientIds.length || !bool('DRY_RUN', true) || bool('GMAIL_DRAFT_ENABLED', false) || bool('EMAIL_SEND_ENABLED', false) || bool('DOCS_APPEND_ENABLED', false) || bool('DOCS_CREATE_ENABLED', false) || bool('DOCS_REPLACE_ENABLED', false))) invalid('CREDENTIAL_PROVISIONING_ENABLED (requires admin clients, dry run, and all write gates disabled)');
    const port = number(env.PORT ? 'PORT' : 'MCP_PORT', 3000);
    if (port > 65535) invalid('PORT/MCP_PORT');
    const allowedOrigins = list('MCP_ALLOWED_ORIGINS').map(value => {
      try { const url = new URL(value); const local = env.NODE_ENV !== 'production' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
        if (url.origin !== value || url.username || url.password || (url.protocol !== 'https:' && !(local && url.protocol === 'http:'))) return invalid('MCP_ALLOWED_ORIGINS'); return value; }
      catch { return invalid('MCP_ALLOWED_ORIGINS'); }
    });
    const responseMode = env.MCP_RESPONSE_MODE || 'auto';
    if (!['auto', 'sse', 'json'].includes(responseMode)) invalid('MCP_RESPONSE_MODE');
    http = { authMode: authMode as HttpConfig['authMode'], bearerToken, adminToken, bearerScopes,
      host: env.MCP_HOST || '127.0.0.1', port, publicUrl, issuer, audience,
      jwksUrl: authMode === 'oauth' ? urlValue('MCP_AUTH_JWKS_URL', new URL('.well-known/jwks.json', issuer.endsWith('/') ? issuer : issuer + '/').toString()) : '',
      clientIds, adminClientIds, allowedOrigins, provisioningEnabled,
      maxBodyBytes: number('MCP_MAX_BODY_BYTES', 1048576), maxRequestsPerMinute: number('MCP_MAX_REQUESTS_PER_MINUTE', 120),
      shutdownMs: number('MCP_SHUTDOWN_TIMEOUT_MS', 30000), responseMode: responseMode as HttpConfig['responseMode'] };
  }
  return {
    transport: transport as Config['transport'], credentialStore: credentialStore as Config['credentialStore'],
    credentialPath: resolve(credentialPath), encryptionKey, http,
    dryRun: bool('DRY_RUN', true), draftEnabled: bool('GMAIL_DRAFT_ENABLED', false),
    sendEnabled: bool('EMAIL_SEND_ENABLED', false), appendEnabled: bool('DOCS_APPEND_ENABLED', false),
    createEnabled: bool('DOCS_CREATE_ENABLED', false), replaceEnabled: bool('DOCS_REPLACE_ENABLED', false),
    allowedDocumentTitles: list('DOCS_ALLOWED_DOCUMENT_TITLES'),
    allowedAddresses: normalizedAddresses!, allowedDomains: domains, allowedDocuments: documents,
    maxSendsPerHour: number('EMAIL_MAX_SENDS_PER_HOUR', 20), maxRecipients: number('EMAIL_MAX_RECIPIENTS', 20),
    maxSubjectBytes: number('EMAIL_MAX_SUBJECT_BYTES', 998), maxBodyBytes: number('EMAIL_MAX_BODY_BYTES', 100000),
    maxAppendCharacters: number('DOCS_MAX_APPEND_CHARACTERS', 20000), requestTimeoutMs: number('GOOGLE_REQUEST_TIMEOUT_MS', 15000),
    dataDir: resolve(dataDir), sqlitePath: resolve(sqlitePath), logLevel: logLevel as Config['logLevel'],
    clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET,
    clientSecretFile: env.GOOGLE_CLIENT_SECRET_FILE, redirectUri,
    keyringAccount: env.GOOGLE_KEYRING_ACCOUNT || 'default',
  };
}
