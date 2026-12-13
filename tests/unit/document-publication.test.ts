import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Application } from '../../src/app.js';
import { loadConfig } from '../../src/config.js';
import { Operations } from '../../src/persistence/operations.js';
import { AppError } from '../../src/errors.js';
import { mapContent, replaceRequest } from '../../src/google/workspace.js';
import { requiredScope } from '../../src/http/authorization.js';

const cleanup: (() => void)[] = [];
afterEach(() => { for (const close of cleanup.splice(0).reverse()) close(); });
function setup(overrides = {}, path = ':memory:', namespace = 'account') {
  const operations = new Operations(path); cleanup.push(() => operations.db.open && operations.close());
  const auth = { authorize: vi.fn(async () => ({ namespace, accessToken: 'PRIVATE', scopes: [] })), status: vi.fn(async () => ({})) };
  const content = { document_id: 'ID', document_title: 'Pulse', document_url: 'url', tabs: [], tab_id: 'tab',
    revision_id: 'rev', text: 'old\n', end_index: 4, replaceable: true };
  const api = { createDocument: vi.fn(async () => ({ status: 'created', document_id: 'ID' })),
    readDocument: vi.fn(async () => content), replaceText: vi.fn(async () => ({ status: 'replaced', document_id: 'ID' })),
    getDocument: vi.fn(async () => content), appendText: vi.fn(async () => ({})),
    sendDraft: vi.fn(async () => ({status:'sent',message_id:'message-1',draft_id:'draft-1',sent_saved_draft:true})), createDraft: vi.fn(async () => ({})), sendEmail: vi.fn(async () => ({})) };
  const config = loadConfig({ DRY_RUN: 'false', DOCS_CREATE_ENABLED: 'true', DOCS_REPLACE_ENABLED: 'true',
    DOCS_ALLOWED_DOCUMENT_TITLES: 'Groww 2026-W48', DOCS_ALLOWED_DOCUMENT_IDS: 'ID', LOG_LEVEL: 'silent' });
  const app = new Application({ ...config, ...overrides }, { api, auth, operations: () => operations });
  return { app, api, auth, operations, content };
}
const create = { title: 'Groww 2026-W48', confirm_create: true, idempotency_key: 'week-create' };
const replace = { document_id: 'ID', text: 'Pulse 😀', required_revision_id: 'rev', confirm_replace: true, idempotency_key: 'week-replace' };
describe('document publication policy and recovery', () => {
  it('previews perform no auth, persistence or Google work', async () => {
    const { app, api, auth, operations } = setup();
    for (const [tool, input] of [['google_docs_create_document', create], ['google_docs_replace_text', replace]] as const)
      expect((await app.call(tool, { ...input, dry_run: true })).status).toBe('dry_run');
    expect(auth.authorize).not.toHaveBeenCalled(); expect(api.createDocument).not.toHaveBeenCalled();
    expect(operations.db.prepare('SELECT COUNT(*) AS n FROM operations').get()).toEqual({ n: 0 });
  });
  it.each([
    [{ createEnabled: false }, create, 'CREATE_DISABLED'],
    [{}, { ...create, confirm_create: false }, 'CONFIRMATION_REQUIRED'],
    [{ allowedDocumentTitles: [] }, create, 'POLICY_DENIED'],
    [{}, { ...create, title: 'Groww 2026-W49' }, 'POLICY_DENIED'],
  ])('denies unapproved creations', async (config, input, code) => {
    const { app, auth } = setup(config);
    expect((await app.call('google_docs_create_document', input)).code).toBe(code);
    expect(auth.authorize).not.toHaveBeenCalled();
  });
  it('requires non-empty stable keys and safe titles', async () => {
    const { app } = setup();
    expect((await app.call('google_docs_create_document', { ...create, idempotency_key: undefined })).code).toBe('INVALID_ARGUMENT');
    expect((await app.call('google_docs_create_document', { ...create, title: 'private\ncontrol' })).code).toBe('INVALID_ARGUMENT');
    expect((await app.call('google_docs_replace_text', { ...replace, idempotency_key: '' })).code).toBe('INVALID_ARGUMENT');
  });
  it('replays a created Doc after restart and permits its read/update only in the same namespace', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'm3-doc-')); cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const path = join(dir, 'ops.sqlite');
    const first = setup({ allowedDocuments: [] }, path);
    expect((await first.app.call('google_docs_create_document', create)).status).toBe('created');
    first.operations.close();
    const second = setup({ allowedDocuments: [] }, path);
    expect((await second.app.call('google_docs_create_document', create)).idempotency_replayed).toBe(true);
    expect(second.api.createDocument).not.toHaveBeenCalled();
    expect((await second.app.call('google_docs_read_document', { document_id: 'ID' })).status).toBe('ok');
    expect((await second.app.call('google_docs_replace_text', replace)).status).toBe('replaced');
    const other = setup({ allowedDocuments: [] }, path, 'other-account');
    expect((await other.app.call('google_docs_read_document', { document_id: 'ID' })).code).toBe('POLICY_DENIED');
  });
  it('conflicts on changed payload and does not repeat a lost creation response', async () => {
    const { app, api } = setup({ allowedDocumentTitles: ['Groww 2026-W48', 'Changed'] });
    await app.call('google_docs_create_document', create);
    expect((await app.call('google_docs_create_document', { ...create, title: 'Changed' })).code).toBe('CONFLICT');
    api.createDocument.mockRejectedValueOnce(new Error('PRIVATE lost response'));
    const uncertain = { ...create, idempotency_key: 'unknown' };
    expect((await app.call('google_docs_create_document', uncertain)).code).toBe('OUTCOME_UNKNOWN');
    expect((await app.call('google_docs_create_document', uncertain)).code).toBe('OUTCOME_UNKNOWN');
    expect(api.createDocument).toHaveBeenCalledTimes(2);
  });
  it('replays replacement without another read/write and conflicts on changed text', async () => {
    const { app, api } = setup();
    expect((await app.call('google_docs_replace_text', replace)).status).toBe('replaced');
    expect((await app.call('google_docs_replace_text', replace)).idempotency_replayed).toBe(true);
    expect(api.readDocument).toHaveBeenCalledTimes(1); expect(api.replaceText).toHaveBeenCalledTimes(1);
    expect((await app.call('google_docs_replace_text', { ...replace, text: 'changed' })).code).toBe('CONFLICT');
  });
  it('refuses stale revisions, non-text structures, missing targets and disabled replacement', async () => {
    const { app, api } = setup();
    expect((await app.call('google_docs_replace_text', { ...replace, required_revision_id: 'stale' })).code).toBe('CONFLICT');
    api.readDocument.mockResolvedValueOnce({ ...setup().content, replaceable: false });
    expect((await app.call('google_docs_replace_text', { ...replace, idempotency_key: 'structures' })).code).toBe('INVALID_ARGUMENT');
    expect((await setup({ allowedDocuments: [] }).app.call('google_docs_replace_text', replace)).code).toBe('POLICY_DENIED');
    expect((await setup({ replaceEnabled: false }).app.call('google_docs_replace_text', replace)).code).toBe('REPLACE_DISABLED');
    expect(api.replaceText).not.toHaveBeenCalled();
  });
  it('records lost replacement responses as unknown and never retries', async () => {
    const { app, api } = setup(); api.replaceText.mockRejectedValueOnce(new AppError('OUTCOME_UNKNOWN', 'Inspect Doc.'));
    expect((await app.call('google_docs_replace_text', replace)).code).toBe('OUTCOME_UNKNOWN');
    expect((await app.call('google_docs_replace_text', replace)).code).toBe('OUTCOME_UNKNOWN');
    expect(api.replaceText).toHaveBeenCalledTimes(1);
  });
  it('prevents concurrent same-key creations', async () => {
    const { app, api } = setup();
    const results = await Promise.all([app.call('google_docs_create_document', create), app.call('google_docs_create_document', create)]);
    expect(results.map(x => x.status).sort()).toEqual(['created', 'error']); expect(api.createDocument).toHaveBeenCalledTimes(1);
  });
  it('assigns Docs write scope and read-only scope correctly', () => {
    for (const tool of ['google_docs_create_document', 'google_docs_replace_text'] as const) {
      expect(requiredScope(tool, {}, false)).toBe('mcp:write:docs');
      expect(requiredScope(tool, { dry_run: true }, false)).toBe('mcp:read');
    }
    expect(requiredScope('google_docs_read_document', {}, false)).toBe('mcp:read');
  });
  it.each(['DOCS_CREATE_ENABLED', 'DOCS_REPLACE_ENABLED'])('forbids provisioning with %s enabled', key => {
    expect(() => loadConfig({ MCP_TRANSPORT: 'streamable-http', CREDENTIAL_STORE: 'encrypted-file',
      CREDENTIAL_ENCRYPTION_KEY: Buffer.alloc(32).toString('base64'), MCP_AUTH_MODE: 'bearer',
      MCP_BEARER_TOKEN: Buffer.alloc(32, 1).toString('base64url'), MCP_ADMIN_TOKEN: Buffer.alloc(32, 2).toString('base64url'),
      MCP_PUBLIC_URL: 'https://example.com/mcp', CREDENTIAL_PROVISIONING_ENABLED: 'true', [key]: 'true' })).toThrow('all write gates disabled');
  });
});
describe('body readback and UTF-16 replacement ranges', () => {
  const body = { content: [{ sectionBreak: {}, endIndex: 1 },
    { startIndex: 1, endIndex: 5, paragraph: { elements: [{ textRun: { content: '😀x\n' } }] } }] };
  it('preserves exact paragraph text, revision and tab with UTF-16 indices', () => {
    const info = mapContent({ revisionId: 'rev', tabs: [{ tabProperties: { tabId: 't' }, documentTab: { body } }] }, 'ID', 20);
    expect(info).toMatchObject({ text: '😀x\n', end_index: 4, tab_id: 't', replaceable: true });
    expect(replaceRequest(info, 'new', 'rev')).toEqual({ writeControl: { requiredRevisionId: 'rev' }, requests: [
      { deleteContentRange: { range: { startIndex: 1, endIndex: 4, tabId: 't' } } },
      { insertText: { text: 'new', location: { index: 1, tabId: 't' } } },
    ] });
  });
  it('inserts into an empty Doc without deleting the mandatory newline', () => {
    const info = mapContent({ body: { content: [{ paragraph: { elements: [{ textRun: { content: '\n' } }] }, endIndex: 2 }] } }, 'ID', 20);
    expect(replaceRequest(info, 'Pulse', 'rev').requests).toHaveLength(1);
  });
  it('requires an explicit tab and rejects missing bodies and oversized paragraph text', () => {
    expect(() => mapContent({ tabs: [{ tabProperties: { tabId: 'a' } }, { tabProperties: { tabId: 'b' } }] }, 'ID', 20)).toThrow('explicit tab');
    expect(() => mapContent({}, 'ID', 20)).toThrow('body');
    expect(() => mapContent({ body }, 'ID', 2)).toThrow('read limit');
  });
  it('marks table/inline-object bodies unsuitable for replacement', () => {
    expect(mapContent({ body: { content: [{ table: {}, endIndex: 10 }] } }, 'ID', 20).replaceable).toBe(false);
    expect(mapContent({ body: { content: [{ paragraph: { elements: [{ inlineObjectElement: {} }] }, endIndex: 3 }] } }, 'ID', 20).replaceable).toBe(false);
  });
});
