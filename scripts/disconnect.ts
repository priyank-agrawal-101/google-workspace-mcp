import { loadEnvironment } from '../src/environment.js';
import { loadConfig } from '../src/config.js';
import { KeyringCredentialStore } from '../src/auth/credential-store.js';
import { disconnect } from '../src/auth/oauth.js';
import { safeError } from '../src/errors.js';

loadEnvironment();
try {
  const config = loadConfig();
  process.stderr.write(JSON.stringify(await disconnect(config, new KeyringCredentialStore(config.keyringAccount))) + '\n');
} catch (e) { const error = safeError(e); process.stderr.write(`${error.code}: ${error.message}\n`); process.exitCode = 1; }
