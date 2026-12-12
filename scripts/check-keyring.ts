import { randomUUID } from 'node:crypto';
import { AsyncEntry } from '@napi-rs/keyring';

const entry = new AsyncEntry('google-workspace-mcp-check', randomUUID());
try {
  await entry.setPassword('temporary-non-secret-test-value');
  if (await entry.getPassword() !== 'temporary-non-secret-test-value') throw new Error();
  await entry.deleteCredential();
  if (await entry.getPassword() !== null) throw new Error();
  process.stdout.write('OS keyring save/load/delete check passed.\n');
} catch {
  process.stderr.write('OS keyring check failed. Unlock/configure the credential store. Offline previews remain available.\n');
  process.exitCode = 1;
} finally { try { await entry.deleteCredential(); } catch { /* Reported above. */ } }
