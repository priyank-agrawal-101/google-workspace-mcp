import type { Config } from '../config.js';
import { KeyringCredentialStore, type CredentialStore } from './credential-store.js';
import { EncryptedCredentialStore } from './encrypted-credential-store.js';

export function createCredentialStore(config: Config): CredentialStore {
  return config.credentialStore === 'encrypted-file'
    ? new EncryptedCredentialStore(config.credentialPath, config.encryptionKey!)
    : new KeyringCredentialStore(config.keyringAccount);
}
