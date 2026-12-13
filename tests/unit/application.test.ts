import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { Application } from '../../src/app.js';
import { loadConfig } from '../../src/config.js';
import { Operations } from '../../src/persistence/operations.js';
import { AppError } from '../../src/errors.js';
import { createLogger } from '../../src/logger.js';
import { COMPOSE_SCOPE, DOCS_SCOPE } from '../../src/policy/write-policy.js';

let operations: Operations;
const email = { to: ['test@example.com'], subject: 'Subject', body: 'PRIVATE BODY', confirm_send: true, confirm_create_draft: true };
const config = loadConfig({ DRY_RUN: 'false', GMAIL_DRAFT_ENABLED: 'true', EMAIL_SEND_ENABLED: 'true', DOCS_APPEND_ENABLED: 'true', EMAIL_ALLOWED_RECIPIENT_DOMAINS: 'example.com', DOCS_ALLOWED_DOCUMENT_IDS: 'ID', LOG_LEVEL: 'silent' });
const auth = { authorize: vi.fn(async () => ({ namespace: 'test-account', accessToken: 'SECRET_TOKEN', scopes: [COMPOSE_SCOPE, DOCS_SCOPE] })), status: vi.fn(async () => ({ status: 'ok', connected: true })) };
const api = {
  createDocument: vi.fn(async () => ({ status: 'created', document_id: 'ID' })),
  readDocument: vi.fn(async () => ({ document_id: 'ID', document_title: 'Test', document_url: 'url', tabs: [], revision_id: 'rev-1', text: 'old\n', end_index: 4, replaceable: true })),
  replaceText: vi.fn(async () => ({ status: 'replaced', document_id: 'ID' })),
  sendDraft: vi.fn(async () => ({status:'sent',message_id:'message-1',draft_id:'draft-1',sent_saved_draft:true})), createDraft: vi.fn(async () => ({ status: 'draft_created', draft_id: 'draft-1' })),
  sendEmail: vi.fn(async () => ({ status: 'sent', message_id: 'message-1' })),
  getDocument: vi.fn(async () => ({ document_id: 'ID', document_title: 'Test', document_url: 'https://docs.google.com/document/d/ID/edit', tabs: [], revision_id: 'rev-1' })),
  appendText: vi.fn(async (_session: unknown, _info: unknown, text: string) => ({ status: 'appended', document_id: 'ID', characters_added: Array.from(text).length })),
};
beforeEach(() => { vi.clearAllMocks(); operations = new Operations(':memory:'); });
afterEach(() => operations.close());
const app = (overrides = {}) => new Application({ ...config, ...overrides }, { auth, api, operations: () => operations });
describe('offline and live policies', () => {
  it('offline calls do not touch credentials, Google, or persistence', async () => {
    const mustNotCall = () => { throw new Error('offline side effect'); };
    const offline = new Application(loadConfig({ LOG_LEVEL: 'silent' }), { auth: { authorize: mustNotCall, status: mustNotCall }, operations: mustNotCall, api: {
      createDocument: mustNotCall, readDocument: mustNotCall, replaceText: mustNotCall, sendEmail: mustNotCall, sendDraft: mustNotCall, createDraft: mustNotCall, getDocument: mustNotCall, appendText: mustNotCall } });
    for (const tool of ['gmail_create_draft', 'gmail_send_email'] as const) {
      const result = await offline.call(tool, { to: ['test@example.com'], subject: 'hello', body: 'hi', dry_run: false });
      expect(result.status).toBe('dry_run'); expect(result.target_access_checked).toBe(false);
    }
    expect((await offline.call('google_docs_append_text', { document_id: 'ID', text: 'hi' })).status).toBe('dry_run');
  });
  it('per-call preview overrides live settings and never stores a live result', async () => {
    const result = await app().call('gmail_send_email', { to: email.to, subject: email.subject, body: email.body, dry_run: true, idempotency_key: 'preview' });
    expect(result.status).toBe('dry_run'); expect(auth.authorize).not.toHaveBeenCalled(); expect(api.sendEmail).not.toHaveBeenCalled();
    expect(operations.db.prepare('SELECT COUNT(*) as count FROM operations').get()).toEqual({ count: 0 });
  });
  it.each([
    ['gmail_send_email', { sendEnabled: false }, 'SEND_DISABLED'],
    ['gmail_create_draft', { draftEnabled: false }, 'DRAFT_DISABLED'],
    ['google_docs_append_text', { appendEnabled: false }, 'APPEND_DISABLED'],
  ] as const)('blocks disabled %s', async (tool, settings, code) => {
    const input = tool === 'google_docs_append_text' ? { document_id: 'ID', text: 'hi', confirm_append: true } : tool === 'gmail_send_email' ? { ...email, confirm_create_draft: undefined } : { ...email, confirm_send: undefined };
    // strict schemas do not accept another tool's confirmation field.
    const clean = Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined));
    expect((await app(settings).call(tool, clean)).code).toBe(code);
    expect(auth.authorize).not.toHaveBeenCalled();
  });
  it.each([undefined, false])('requires confirmation %j on every live write', async confirmed => {
    const base = { to: email.to, subject: email.subject, body: email.body };
    expect((await app().call('gmail_send_email', { ...base, confirm_send: confirmed })).code).toBe('CONFIRMATION_REQUIRED');
    expect((await app().call('gmail_create_draft', { ...base, confirm_create_draft: confirmed })).code).toBe('CONFIRMATION_REQUIRED');
    expect((await app().call('google_docs_append_text', { document_id: 'ID', text: 'hi', confirm_append: confirmed })).code).toBe('CONFIRMATION_REQUIRED');
    expect(auth.authorize).not.toHaveBeenCalled();
  });
  it('enforces cc/bcc, exact domains, exact address local case, and default deny', async () => {
    const base = { to: email.to, subject: email.subject, body: email.body, confirm_send: true };
    for (const bad of ['other@evil-example.com', 'other@sub.example.com', 'other@example.com.evil']) {
      expect((await app().call('gmail_send_email', { ...base, bcc: [bad] })).code).toBe('POLICY_DENIED');
    }
    expect((await app({ allowedDomains: [], allowedAddresses: [] }).call('gmail_send_email', base)).code).toBe('POLICY_DENIED');
    expect((await app({ allowedDomains: [], allowedAddresses: ['Test@example.com'] }).call('gmail_send_email', base)).code).toBe('POLICY_DENIED');
    expect((await app().call('google_docs_append_text', { document_id: 'OTHER', text: 'hi', confirm_append: true })).code).toBe('POLICY_DENIED');
  });
  it('invalid inputs return safe structured errors', async () => {
    const result = await app().call('gmail_send_email', { body: 'PRIVATE BODY' });
    expect(result.code).toBe('INVALID_ARGUMENT'); expect(JSON.stringify(result)).not.toContain('PRIVATE BODY');
  });
});
describe('live orchestration through adapters', () => {
  it('creates only a draft and replays a completed key', async () => {
    const args = { to: email.to, subject: email.subject, body: email.body, confirm_create_draft: true, idempotency_key: 'draft' };
    const application = app();
    expect((await application.call('gmail_create_draft', args)).status).toBe('draft_created');
    expect((await application.call('gmail_create_draft', args)).idempotency_replayed).toBe(true);
    expect(api.createDraft).toHaveBeenCalledTimes(1); expect(api.sendEmail).not.toHaveBeenCalled();
    expect((await application.call('gmail_create_draft', { ...args, body: 'Changed' })).code).toBe('CONFLICT');
  });
  it('never blindly repeats an uncertain send', async () => {
    api.sendEmail.mockRejectedValueOnce(new Error('connection lost PRIVATE BODY'));
    const args = { to: email.to, subject: email.subject, body: email.body, confirm_send: true, idempotency_key: 'unknown' };
    const application = app();
    expect((await application.call('gmail_send_email', args)).code).toBe('OUTCOME_UNKNOWN');
    expect((await application.call('gmail_send_email', args)).code).toBe('OUTCOME_UNKNOWN');
    expect(api.sendEmail).toHaveBeenCalledTimes(1);
  });
  it('checks current policy before replay and consumes one quota reservation', async () => {
    const args = { to: email.to, subject: email.subject, body: email.body, confirm_send: true, idempotency_key: 'one' };
    expect((await app().call('gmail_send_email', args)).status).toBe('sent');
    expect((await app({ allowedDomains: [] }).call('gmail_send_email', args)).code).toBe('POLICY_DENIED');
    expect((await app({ maxSendsPerHour: 1 }).call('gmail_send_email', args)).idempotency_replayed).toBe(true);
    expect((await app({ maxSendsPerHour: 1 }).call('gmail_send_email', { ...args, idempotency_key: 'two' })).code).toBe('RATE_LIMITED');
    expect(api.sendEmail).toHaveBeenCalledTimes(1);
  });
  it('appends exact prepared text; replay skips target lookup', async () => {
    const application = app();
    const args = { document_id: 'https://docs.google.com/document/d/ID/edit', text: '😀 PRIVATE NOTES', tab_id: 'tab', confirm_append: true, idempotency_key: 'append' };
    const preview = await application.call('google_docs_append_text', { ...args, dry_run: true });
    const result = await application.call('google_docs_append_text', args);
    expect(result.status).toBe('appended');
    expect(api.appendText.mock.calls[0]?.[2]).toBe(preview.preview);
    expect((await application.call('google_docs_append_text', args)).idempotency_replayed).toBe(true);
    expect(api.getDocument).toHaveBeenCalledTimes(1); expect(api.appendText).toHaveBeenCalledTimes(1);
  });
  it('metadata failures do not dispatch or consume quotas', async () => {
    api.getDocument.mockRejectedValueOnce(new AppError('RESOURCE_NOT_FOUND', 'Not found.'));
    expect((await app().call('google_docs_append_text', { document_id: 'ID', text: 'hi', confirm_append: true })).code).toBe('RESOURCE_NOT_FOUND');
    expect(api.appendText).not.toHaveBeenCalled();
  });
  it('normalizes scope failures and logs no message, document, or credential content', async () => {
    let captured = '';
    const application = new Application(config, { auth, api, operations: () => operations, log: createLogger('info', text => { captured += text; }) });
    auth.authorize.mockRejectedValueOnce(new AppError('INSUFFICIENT_SCOPE', 'Missing scope.'));
    expect((await application.call('gmail_send_email', { to: email.to, subject: email.subject, body: email.body, confirm_send: true })).code).toBe('INSUFFICIENT_SCOPE');
    await application.call('google_docs_append_text', { document_id: 'ID', text: 'PRIVATE NOTES', dry_run: true });
    expect(captured).not.toMatch(/SECRET_TOKEN|PRIVATE BODY|PRIVATE NOTES|test@example.com/);
    const injected = { category: 'success', body: 'PRIVATE BODY', token: 'SECRET_TOKEN' };
    createLogger('info', text => { captured += text; })(injected);
    expect(captured).not.toContain('SECRET_TOKEN');
  });
});
