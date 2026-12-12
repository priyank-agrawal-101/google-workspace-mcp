import type { Credentials } from 'google-auth-library';
import { z } from 'zod';
import { AppError } from '../errors.js';

export interface StoredCredential { namespace: string; tokens: Credentials }
export interface CredentialStore {
  load(): Promise<StoredCredential | null>;
  save(value: StoredCredential): Promise<void>;
  remove(): Promise<void>;
}

export const recordSchema = z.object({ namespace: z.string().uuid(), tokens: z.object({
  access_token: z.string().nullable().optional(), refresh_token: z.string().nullable().optional(),
  expiry_date: z.number().nullable().optional(), scope: z.string().optional(),
  token_type: z.string().nullable().optional(), id_token: z.string().nullable().optional(),
}).passthrough() });

export class KeyringCredentialStore implements CredentialStore {
  constructor(private readonly account: string, private readonly service = 'google-workspace-mcp') {}
  private async entry() {
    try {
      const { AsyncEntry } = await import('@napi-rs/keyring');
      return new AsyncEntry(this.service, this.account);
    } catch { throw new AppError('AUTH_REQUIRED', 'OS credential store is unavailable. Install a supported keyring backend; offline previews still work.'); }
  }
  async load(): Promise<StoredCredential | null> {
    try {
      const value = await (await this.entry()).getPassword();
      return value === null ? null : recordSchema.parse(JSON.parse(value));
    } catch { throw new AppError('AUTH_REQUIRED', 'Cannot read valid credentials from the OS store. Unlock the keyring or run disconnect and authorize again.'); }
  }
  async save(value: StoredCredential): Promise<void> {
    try { await (await this.entry()).setPassword(JSON.stringify(value)); }
    catch { throw new AppError('AUTH_REQUIRED', 'Cannot persist credentials securely. Unlock or configure the OS credential store.'); }
  }
  async remove(): Promise<void> {
    try { await (await this.entry()).deleteCredential(); }
    catch { throw new AppError('AUTH_REQUIRED', 'Local credential deletion could not be confirmed. Unlock the OS credential store and retry disconnect.'); }
  }
}
