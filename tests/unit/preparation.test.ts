import { describe, it, expect } from 'vitest';
import { loadConfig } from '../../src/config.js';
import { prepareEmail, composeEmail, validateAddress } from '../../src/preparation/email.js';
import { normalizeDocumentId, prepareAppend } from '../../src/preparation/document.js';
import { draftSchema, sendSchema } from '../../src/schemas/email.js';
import { appendSchema, infoSchema } from '../../src/schemas/docs.js';
import { payloadHash } from '../../src/persistence/operations.js';

const config = loadConfig({});
const email = { to: ['Learner@EXAMPLE.COM'], subject: 'Learning', body: 'Hello' };
describe('email preparation', () => {
  it.each(['bad', 'a\r\nBcc:b@example.com', 'Name <a@example.com>', '.a@example.com', 'a..b@example.com', 'a@-bad.com', 'é@example.com'])('rejects invalid address %j', value => {
    expect(() => validateAddress(value)).toThrow();
  });
  it('preserves local part case and normalizes domain', () => expect(validateAddress('Learner@EXAMPLE.COM')).toBe('Learner@example.com'));
  it.each(['hi\nBcc: b@example.com', 'hi\rthere'])('blocks header injection %j', subject => {
    expect(() => prepareEmail({ ...email, subject }, config)).toThrow('CR or LF');
  });
  it('validates cc, bcc, reply-to, and total counts', () => {
    expect(() => prepareEmail({ ...email, bcc: ['bad'] }, config)).toThrow();
    expect(() => prepareEmail({ ...email, reply_to: 'a@example.com\n' }, config)).toThrow();
    expect(() => prepareEmail({ ...email, cc: ['other@example.com'] }, { ...config, maxRecipients: 1 })).toThrow();
  });
  it('enforces byte sizes including multi-byte characters', () => {
    expect(() => prepareEmail({ ...email, body: '😀' }, { ...config, maxBodyBytes: 3 })).toThrow();
    expect(() => prepareEmail({ ...email, subject: 'é' }, { ...config, maxSubjectBytes: 1 })).toThrow();
  });
  it('builds safe Unicode MIME and retains Bcc for Gmail delivery', async () => {
    const raw = await composeEmail(prepareEmail({ ...email, subject: 'Hello नमस्ते', body: 'Line one\n😀 café', bcc: ['hidden@example.com'] }, config));
    expect(raw).toMatch(/^[A-Za-z0-9_-]+$/);
    const mime = Buffer.from(raw, 'base64url').toString('utf8');
    expect(mime).toContain('Bcc: hidden@example.com');
    expect(mime).toMatch(/Subject: =\?UTF-8\?/i);
    expect(mime).toMatch(/Content-Type: text\/plain; charset=utf-8/i);
    expect(mime).toMatch(/=F0=9F=98=80/);
    expect(mime.replaceAll('\r\n', '')).not.toContain('\n');
  });
  it('folds a maximum-size unbroken ASCII subject within RFC line limits', async () => {
    const raw = await composeEmail(prepareEmail({ ...email, subject: 'a'.repeat(998) }, config));
    const lines = Buffer.from(raw, 'base64url').toString().split('\r\n');
    expect(Math.max(...lines.map(x => Buffer.byteLength(x)))).toBeLessThanOrEqual(998);
    expect(lines.some(x => x.startsWith(' '))).toBe(true);
  });
});
describe('document normalization and exact insertion', () => {
  it.each(['DOCUMENT_ID', 'https://docs.google.com/document/d/DOCUMENT_ID/edit?usp=sharing', 'https://docs.google.com/document/u/0/d/DOCUMENT_ID/edit'])('accepts %s', input => expect(normalizeDocumentId(input)).toBe('DOCUMENT_ID'));
  it.each(['https://evil.example/document/d/ID', 'http://docs.google.com/document/d/ID', 'https://docs.google.com.evil/document/d/ID', 'https://user@docs.google.com/document/d/ID', 'https://docs.google.com/document/d/%2f', 'https://docs.google.com:444/document/d/ID', '../secret'])('rejects %s', value => expect(() => normalizeDocumentId(value)).toThrow());
  it.each([['none', '😀'], ['newline', '\n😀'], ['blank_line', '\n\n😀']] as const)('uses %s separator exactly', (separator, text) => {
    const result = prepareAppend(appendSchema.parse({ document_id: 'ID', text: '😀', separator }), config);
    expect(result.text).toBe(text); expect(result.characters_added).toBe(Array.from(text).length);
  });
  it('rejects whitespace and counts separators toward size', () => {
    expect(() => prepareAppend(appendSchema.parse({ document_id: 'ID', text: '  \n' }), config)).toThrow();
    expect(() => prepareAppend(appendSchema.parse({ document_id: 'ID', text: '😀' }), { ...config, maxAppendCharacters: 2 })).toThrow();
  });
});
describe('contracts and config', () => {
  it('requires email fields but permits preview without confirmation', () => {
    for (const schema of [draftSchema, sendSchema]) {
      expect(schema.safeParse(email).success).toBe(true);
      for (const key of ['to', 'subject', 'body']) {
        const partial = { ...email } as Record<string, unknown>; delete partial[key];
        expect(schema.safeParse(partial).success).toBe(false);
      }
      expect(schema.safeParse({ ...email, to: [] }).success).toBe(false);
      expect(schema.safeParse({ ...email, surprise: true }).success).toBe(false);
      expect(schema.safeParse({ ...email, dry_run: 'true' }).success).toBe(false);
    }
  });
  it('requires docs inputs, validates enums and applies default separator', () => {
    expect(infoSchema.safeParse({}).success).toBe(false);
    expect(appendSchema.safeParse({ document_id: 'ID' }).success).toBe(false);
    expect(appendSchema.safeParse({ document_id: 'ID', text: 'hi', separator: 'other' }).success).toBe(false);
    expect(appendSchema.parse({ document_id: 'ID', text: 'hi' }).separator).toBe('blank_line');
  });
  it('defaults to offline gates and rejects invalid config without echoing values', () => {
    expect(config.dryRun).toBe(true); expect(config.sendEnabled).toBe(false);
    expect(() => loadConfig({ DRY_RUN: 'yes-secret' })).toThrow('DRY_RUN');
    expect(() => loadConfig({ GOOGLE_REQUEST_TIMEOUT_MS: '-1' })).toThrow();
    expect(() => loadConfig({ APP_DATA_DIR: './relative' })).toThrow();
    expect(() => loadConfig({ GOOGLE_REDIRECT_URI: 'https://evil.example' })).toThrow();
    expect(() => loadConfig({ EMAIL_ALLOWED_RECIPIENT_DOMAINS: '*.example.com' })).toThrow();
  });
  it('hashes semantic objects independent of property order but preserves content and recipient order', () => {
    expect(payloadHash({ b: 2, a: 1 })).toBe(payloadHash({ a: 1, b: 2 }));
    expect(payloadHash({ text: ' hi' })).not.toBe(payloadHash({ text: 'hi' }));
    expect(payloadHash({ to: ['a', 'b'] })).not.toBe(payloadHash({ to: ['b', 'a'] }));
  });
});
