import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdir, open, rename, chmod, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { AppError } from '../errors.js';
import { recordSchema, type CredentialStore, type StoredCredential } from './credential-store.js';

const aad = Buffer.from('google-workspace-mcp:credentials:v1');
const envelopeSchema = z.object({ version: z.literal(1), key_id: z.string().regex(/^[a-f0-9]{16}$/),
  nonce: z.string().max(24), ciphertext: z.string().min(1).max(90000), tag: z.string().max(24) }).strict();
export type CredentialEnvelope = z.infer<typeof envelopeSchema>;
const failure = () => new AppError('AUTH_REQUIRED', 'Encrypted credential storage failed. Check the protected file and encryption key; no plaintext fallback is available.');

export class CredentialCipher {
  private readonly key: Buffer;
  readonly keyId: string;
  constructor(key: string) {
    this.key = Buffer.from(key, 'base64');
    if (this.key.length !== 32 || this.key.toString('base64') !== key) throw failure();
    this.keyId = createHash('sha256').update(this.key).digest('hex').slice(0, 16);
  }
  encrypt(record: StoredCredential): CredentialEnvelope {
    const normalized = recordSchema.parse(record);
    const plain = Buffer.from(JSON.stringify(normalized));
    if (plain.length > 65536) throw failure();
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, nonce); cipher.setAAD(aad);
    const ciphertext = Buffer.concat([cipher.update(plain), cipher.final()]);
    return { version: 1, key_id: this.keyId, nonce: nonce.toString('base64'), ciphertext: ciphertext.toString('base64'), tag: cipher.getAuthTag().toString('base64') };
  }
  decrypt(input: unknown): StoredCredential {
    try {
      const envelope = envelopeSchema.parse(input);
      if (envelope.key_id !== this.keyId) throw failure();
      const decode = (s: string) => { const b = Buffer.from(s, 'base64'); if (b.toString('base64') !== s) throw failure(); return b; };
      const nonce = decode(envelope.nonce), tag = decode(envelope.tag), ciphertext = decode(envelope.ciphertext);
      if (nonce.length !== 12 || tag.length !== 16 || ciphertext.length > 65536) throw failure();
      const decipher = createDecipheriv('aes-256-gcm', this.key, nonce); decipher.setAAD(aad); decipher.setAuthTag(tag);
      return recordSchema.parse(JSON.parse(Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8')));
    } catch { throw failure(); }
  }
}

export class EncryptedCredentialStore implements CredentialStore {
  readonly cipher: CredentialCipher;
  private queue: Promise<void> = Promise.resolve();
  constructor(private readonly path: string, key: string) { this.cipher = new CredentialCipher(key); }
  private serialized(fn: () => Promise<void>): Promise<void> {
    const next = this.queue.catch(() => {}).then(fn); this.queue = next; return next;
  }
  async load(): Promise<StoredCredential | null> {
    try {
      const handle = await open(this.path, 'r');
      try { if ((await handle.stat()).size > 100000) throw failure(); return this.cipher.decrypt(JSON.parse(await handle.readFile('utf8'))); }
      finally { await handle.close(); }
    } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null; throw failure(); }
  }
  save(record: StoredCredential): Promise<void> {
    return this.serialized(async () => {
      const temporary = join(dirname(this.path), `.credential-${randomUUID()}.tmp`);
      try {
        const content = JSON.stringify(this.cipher.encrypt(record));
        await mkdir(dirname(this.path), { recursive: true, mode: 0o700 });
        const handle = await open(temporary, 'wx', 0o600);
        try { await handle.writeFile(content); await handle.sync(); } finally { await handle.close(); }
        await rename(temporary, this.path); await chmod(this.path, 0o600);
        if (process.platform !== 'win32') { const directory = await open(dirname(this.path), 'r'); try { await directory.sync(); } finally { await directory.close(); } }
      } catch { throw failure(); }
      finally { await unlink(temporary).catch(() => {}); }
    });
  }
  remove(): Promise<void> { return this.serialized(async () => {
    try { await unlink(this.path); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw failure(); }
  }); }
  async provision(envelope: unknown): Promise<void> { await this.save(this.cipher.decrypt(envelope)); }
}
