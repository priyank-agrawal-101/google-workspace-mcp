import { beforeAll, afterAll, afterEach, describe, expect, it } from 'vitest';
import nock from 'nock';
import { GoogleWorkspace, appendRequest, mapDocument } from '../../src/google/workspace.js';
import { googleError, safeRead } from '../../src/google/errors.js';
import { loadConfig } from '../../src/config.js';

const config = loadConfig({ GOOGLE_REQUEST_TIMEOUT_MS: '2000' });
const session = { namespace: 'account', accessToken: 'TEST-NOT-A-REAL-TOKEN', scopes: [] };
beforeAll(() => nock.disableNetConnect());
afterEach(() => { expect(nock.isDone()).toBe(true); nock.cleanAll(); });
afterAll(() => nock.enableNetConnect());
describe('Google adapters without real Google access', () => {
  it('sends once with static bearer authorization and exact raw MIME', async () => {
    nock('https://gmail.googleapis.com', { reqheaders: { authorization: 'Bearer TEST-NOT-A-REAL-TOKEN' } })
      .post('/gmail/v1/users/me/messages/send', { raw: 'MIME' }).reply(200, { id: 'message', threadId: 'thread' });
    expect(await new GoogleWorkspace(config).sendEmail(session, 'MIME')).toMatchObject({ status: 'sent', message_id: 'message', thread_id: 'thread' });
  });
  it.each([500, 401, 403])('does not retry or refresh/replay a write after HTTP %i', async status => {
    nock('https://gmail.googleapis.com').post('/gmail/v1/users/me/messages/send').reply(status, { error: { message: 'PRIVATE PROVIDER TEXT' } });
    const expected = status === 500 ? 'OUTCOME_UNKNOWN' : status === 401 ? 'AUTH_EXPIRED' : 'PERMISSION_DENIED';
    await expect(new GoogleWorkspace(config).sendEmail(session, 'MIME')).rejects.toMatchObject({ code: expected });
  });
  it('creates a draft using only the draft endpoint', async () => {
    nock('https://gmail.googleapis.com').post('/gmail/v1/users/me/drafts', { message: { raw: 'MIME' } }).reply(200, { id: 'draft', message: { id: 'message' } });
    expect(await new GoogleWorkspace(config).createDraft(session, 'MIME')).toMatchObject({ status: 'draft_created', draft_id: 'draft' });
  });
  it('reads metadata with field selection and bounded read retries', async () => {
    nock('https://docs.googleapis.com').get('/v1/documents/ID').query(query => query.includeTabsContent === 'true' && typeof query.fields === 'string' && !query.fields.includes('body')).reply(503, {});
    nock('https://docs.googleapis.com').get('/v1/documents/ID').query(true).reply(200, { documentId: 'ID', title: 'Test', revisionId: 'rev', tabs: [{ tabProperties: { tabId: 't', title: 'Tab' }, documentTab: { body: { content: [{ text: 'PRIVATE BODY' }] } } }] });
    const info = await new GoogleWorkspace(config).getDocument(session, 'ID', 't');
    expect(info.tabs).toEqual([{ tab_id: 't', title: 'Tab' }]); expect(JSON.stringify(info)).not.toContain('PRIVATE BODY');
  });
  it('appends with a revision and end-of-segment tab, with no replacement request', async () => {
    const info = { document_id: 'ID', document_title: 'Test', document_url: 'url', tabs: [], revision_id: 'rev' };
    const body = { requests: [{ insertText: { text: '\n\n😀', endOfSegmentLocation: { tabId: 't' } } }], writeControl: { requiredRevisionId: 'rev' } };
    expect(appendRequest(info, '\n\n😀', 't')).toEqual(body);
    nock('https://docs.googleapis.com').post('/v1/documents/ID:batchUpdate', body).reply(200, { replies: [{}] });
    expect(await new GoogleWorkspace(config).appendText(session, info, '\n\n😀', 't')).toMatchObject({ status: 'appended', characters_added: 3 });
  });
});
describe('safe mapping and retry policy', () => {
  it.each([[401, 'AUTH_EXPIRED'], [403, 'PERMISSION_DENIED'], [404, 'RESOURCE_NOT_FOUND'], [429, 'RATE_LIMITED'], [412, 'CONFLICT'], [400, 'INVALID_ARGUMENT']] as const)('maps %i without raw provider details', (status, code) => {
    const error = googleError({ response: { status, data: { error: { message: 'SECRET PROVIDER BODY' } } } });
    expect(error.code).toBe(code); expect(error.message).not.toContain('SECRET');
  });
  it('maps timeout writes to unknown and caps reads at three total attempts', async () => {
    expect(googleError(new Error('timeout'), true).code).toBe('OUTCOME_UNKNOWN');
    let attempts = 0;
    await expect(safeRead(async () => { attempts++; throw { response: { status: 503 } }; }, 2000, async () => {})).rejects.toMatchObject({ code: 'GOOGLE_API_ERROR' });
    expect(attempts).toBe(3);
  });
  it('honors Retry-After within the deadline and never retries permission failures', async () => {
    let attempts = 0;
    await expect(safeRead(async () => { attempts++; throw { response: { status: 429, headers: new Headers({ 'retry-after': '60' }) } }; }, 100)).rejects.toMatchObject({ code: 'RATE_LIMITED' });
    expect(attempts).toBe(1);
    attempts = 0;
    await expect(safeRead(async () => { attempts++; throw { response: { status: 403 } }; }, 1000)).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    expect(attempts).toBe(1);
  });
  it('validates selected tabs and safely flattens nested metadata', () => {
    const document = { tabs: [{ tabProperties: { tabId: 'one' }, childTabs: [{ tabProperties: { tabId: 'two' } }] }] };
    expect(mapDocument(document, 'ID', 'two').tabs).toHaveLength(2);
    expect(() => mapDocument(document, 'ID', 'bad')).toThrow('tab_id');
  });
  it('reports a Google revision mismatch as a conflict without echoing its message', () => {
    const error = googleError({ response: { status: 400, data: { error: { message: 'The provided revision ID does not match the current revision; PRIVATE TEXT.' } } } }, true);
    expect(error.code).toBe('CONFLICT'); expect(error.message).not.toContain('PRIVATE TEXT');
  });
});

describe('weekly document Google endpoints', () => {
  it('creates an empty document once, retaining its confirmed ID', async () => {
    nock('https://docs.googleapis.com').post('/v1/documents', { title: 'Groww 2026-W48' }).query({ fields: 'documentId,title' })
      .reply(200, { documentId: 'NEW_ID', title: 'Groww 2026-W48' });
    expect(await new GoogleWorkspace(config).createDocument(session, 'Groww 2026-W48'))
      .toMatchObject({ status: 'created', document_id: 'NEW_ID', content_written: false });
  });
  it.each([500, 401, 403])('does not retry document creation after HTTP %i', async status => {
    nock('https://docs.googleapis.com').post('/v1/documents').query(true).reply(status, {});
    await expect(new GoogleWorkspace(config).createDocument(session, 'Pulse'))
      .rejects.toMatchObject({ code: status === 500 ? 'OUTCOME_UNKNOWN' : status === 401 ? 'AUTH_EXPIRED' : 'PERMISSION_DENIED' });
  });
  it('preserves unknown outcome when creation lacks a valid confirmed ID', async () => {
    nock('https://docs.googleapis.com').post('/v1/documents').query(true).reply(200, { title: 'Pulse' });
    await expect(new GoogleWorkspace(config).createDocument(session, 'Pulse')).rejects.toMatchObject({ code: 'OUTCOME_UNKNOWN' });
  });
  it('reads body and revision for the selected tab, not recipient access', async () => {
    nock('https://docs.googleapis.com').get('/v1/documents/ID').query({ includeTabsContent: 'true', fields: 'documentId,title,revisionId,body,tabs' })
      .reply(200, { documentId: 'ID', revisionId: 'rev', tabs: [{ tabProperties: { tabId: 't' }, documentTab: {
        body: { content: [{ paragraph: { elements: [{ textRun: { content: 'Pulse\n' } }] }, endIndex: 7 }] },
      } }] });
    expect(await new GoogleWorkspace(config).readDocument(session, 'ID', 't')).toMatchObject({ text: 'Pulse\n', end_index: 6, tab_id: 't', revision_id: 'rev' });
  });
  it('replaces in a single revision-guarded batch and reports unverified layout/access', async () => {
    const info = { document_id: 'ID', document_title: 'Test', document_url: 'url', tabs: [], tab_id: 't',
      revision_id: 'rev', text: 'old\n', end_index: 4, replaceable: true };
    nock('https://docs.googleapis.com').post('/v1/documents/ID:batchUpdate', {
      writeControl: { requiredRevisionId: 'rev' }, requests: [
        { deleteContentRange: { range: { startIndex: 1, endIndex: 4, tabId: 't' } } },
        { insertText: { text: 'Pulse 😀', location: { index: 1, tabId: 't' } } },
      ],
    }).reply(200, {});
    expect(await new GoogleWorkspace(config).replaceText(session, info, 'Pulse 😀', 'rev'))
      .toMatchObject({ status: 'replaced', body_verified: false, layout_verified: false, recipient_access_verified: false });
  });
  it('does not retry an ambiguous replacement', async () => {
    nock('https://docs.googleapis.com').post('/v1/documents/ID:batchUpdate').reply(500, {});
    const info = { document_id: 'ID', document_title: 'Test', document_url: 'url', tabs: [], text: '\n', end_index: 1, replaceable: true };
    await expect(new GoogleWorkspace(config).replaceText(session, info, 'Pulse', 'rev')).rejects.toMatchObject({ code: 'OUTCOME_UNKNOWN' });
  });
});
