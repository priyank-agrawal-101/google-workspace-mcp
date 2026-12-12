import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { AppError } from './errors.js';
import { validateAddress } from './address.js';

export interface Config {
  dryRun: boolean;
  draftEnabled: boolean;
  sendEnabled: boolean;
  appendEnabled: boolean;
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
  const base = process.platform === 'darwin'
    ? join(homedir(), 'Library', 'Application Support')
    : process.platform === 'win32'
      ? (env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'))
      : (env.XDG_DATA_HOME || join(homedir(), '.local', 'share'));
  const dataDir = env.APP_DATA_DIR || join(base, 'google-workspace-mcp');
  const sqlitePath = env.SQLITE_PATH || join(dataDir, 'operations.sqlite');
  if (!isAbsolute(dataDir)) invalid('APP_DATA_DIR (use an absolute path)');
  if (!isAbsolute(sqlitePath)) invalid('SQLITE_PATH (use an absolute path)');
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
  return {
    dryRun: bool('DRY_RUN', true), draftEnabled: bool('GMAIL_DRAFT_ENABLED', false),
    sendEnabled: bool('EMAIL_SEND_ENABLED', false), appendEnabled: bool('DOCS_APPEND_ENABLED', false),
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
