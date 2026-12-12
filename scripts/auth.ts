import { spawn } from 'node:child_process';
import { loadEnvironment } from '../src/environment.js';
import { loadConfig } from '../src/config.js';
import { createCredentialStore } from '../src/auth/store-factory.js';
import { login } from '../src/auth/oauth.js';
import { safeError } from '../src/errors.js';

loadEnvironment();
try {
  const config = loadConfig();
  await login(config, createCredentialStore(config), async url => {
    // Consent URL has client ID, state, scopes and PKCE challenge; no token or client secret.
    process.stderr.write('Authorize Google in your browser. If it does not open, visit:\n' + url + '\n');
    const command = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'rundll32' : 'xdg-open';
    const args = process.platform === 'win32' ? ['url.dll,FileProtocolHandler', url] : [url];
    const child = spawn(command, args, { stdio: 'ignore', shell: false });
    child.on('error', () => { process.stderr.write('Open the displayed consent URL manually.\n'); });
    child.unref();
  });
  process.stderr.write('Google authorization saved in the configured secure credential store. Global dry run and feature gates remain as configured.\n');
} catch (e) {
  const error = safeError(e);
  process.stderr.write(`${error.code}: ${error.message}\n`); process.exitCode = 1;
}
