import { afterEach, beforeAll, afterAll, describe, expect, it, vi } from 'vitest';
import nock from 'nock';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Application } from '../../src/app.js';
import { loadConfig } from '../../src/config.js';
import { Operations } from '../../src/persistence/operations.js';
import { AppError } from '../../src/errors.js';
import { prepareEmail } from '../../src/preparation/email.js';
import { payloadHash } from '../../src/persistence/operations.js';
import { GoogleWorkspace } from '../../src/google/workspace.js';
import { requiredScope } from '../../src/http/authorization.js';

const cleanup: (() => void)[] = [];
afterEach(() => { for (const close of cleanup.splice(0).reverse()) close(); });
const config = loadConfig({ DRY_RUN:'false', EMAIL_SEND_ENABLED:'true', GMAIL_DRAFT_ENABLED:'true',
  EMAIL_ALLOWED_RECIPIENT_ADDRESSES:'test@example.com', LOG_LEVEL:'silent' });
const email = {to:['test@example.com'],subject:'Pulse',body:'PRIVATE BODY'};
const send = {...email,draft_id:'draft-1',idempotency_key:'send-key',confirm_send:true};
function setup(namespace='account', path=':memory:') {
  const operations = new Operations(path); cleanup.push(() => operations.db.open && operations.close());
  const auth = {authorize:vi.fn(async () => ({namespace, accessToken:'PRIVATE',scopes:[]})), status:vi.fn(async () => ({}))};
  const api = { createDraft:vi.fn(async () => ({status:'draft_created',draft_id:'draft-1'})),
    sendDraft:vi.fn(async (_session: unknown, _draftId: string, _raw: string) => ({status:'sent',message_id:'message-1',draft_id:'draft-1',sent_saved_draft:true})),
    sendEmail:vi.fn(async () => ({})), createDocument:vi.fn(async () => ({})),
    getDocument:vi.fn(async () => ({document_id:'ID',document_title:'title',document_url:'url',tabs:[]})),
    readDocument:vi.fn(async () => ({document_id:'ID',document_title:'title',document_url:'url',tabs:[],text:'\n',end_index:1,replaceable:true})),
    replaceText:vi.fn(async () => ({})), appendText:vi.fn(async () => ({})) };
  const app = new Application(config,{auth,api,operations:()=>operations});
  return {app,api,auth,operations};
}
async function draft(app: Application) {
  expect((await app.call('gmail_create_draft',{...email,idempotency_key:'draft-key',confirm_create_draft:true})).status).toBe('draft_created');
}
describe('saved draft sending and durable status', () => {
  it('previews never touch Google, credentials or operation storage', async () => {
    const {app,api,auth,operations}=setup();
    expect((await app.call('gmail_send_draft',{...send,dry_run:true,confirm_send:false})).status).toBe('dry_run');
    expect(auth.authorize).not.toHaveBeenCalled();expect(api.sendDraft).not.toHaveBeenCalled();
    expect(operations.db.prepare('SELECT COUNT(*) AS n FROM operations').get()).toEqual({n:0});
  });
  it('sends the recorded draft ID once and replays even a different key', async () => {
    const {app,api}=setup(); await draft(app);
    expect((await app.call('gmail_send_draft',send)).status).toBe('sent');
    expect((await app.call('gmail_send_draft',send)).idempotency_replayed).toBe(true);
    expect((await app.call('gmail_send_draft',{...send,idempotency_key:'other'})).idempotency_replayed).toBe(true);
    expect(api.sendDraft).toHaveBeenCalledTimes(1);expect(api.sendEmail).not.toHaveBeenCalled();
    expect(api.sendDraft.mock.calls[0]?.[1]).toBe('draft-1');
  });
  it('requires confirmed creation, same account and approved content', async () => {
    const {app,api,operations}=setup();
    expect((await app.call('gmail_send_draft',send)).code).toBe('POLICY_DENIED');
    await draft(app);
    expect((await app.call('gmail_send_draft',{...send,body:'changed'})).code).toBe('POLICY_DENIED');
    expect((await app.call('gmail_send_draft',{...send,confirm_send:false})).code).toBe('CONFIRMATION_REQUIRED');
    const other=setup('other');
    expect((await other.app.call('gmail_send_draft',send)).code).toBe('POLICY_DENIED');
    expect(api.sendDraft).not.toHaveBeenCalled();
    expect(operations.draftHash('account','draft-1')).toBe(payloadHash(prepareEmail(email,config)));
  });
  it('unknown sends cannot be repeated under a new key', async () => {
    const {app,api}=setup();await draft(app);
    api.sendDraft.mockRejectedValueOnce(new AppError('OUTCOME_UNKNOWN','Lost reply'));
    expect((await app.call('gmail_send_draft',send)).code).toBe('OUTCOME_UNKNOWN');
    expect((await app.call('gmail_send_draft',{...send,idempotency_key:'new'})).code).toBe('OUTCOME_UNKNOWN');
    expect(api.sendDraft).toHaveBeenCalledTimes(1);
    expect(await app.call('gmail_get_operation_status',{tool:'gmail_send_draft',idempotency_key:'send-key'}))
      .toMatchObject({status:'ok',operation_state:'uncertain'});
  });
  it('status returns confirmed references without content and treats missing keys as unknown', async () => {
    const {app}=setup();await draft(app);await app.call('gmail_send_draft',send);
    const status=await app.call('gmail_get_operation_status',{tool:'gmail_send_draft',idempotency_key:'send-key'});
    expect(status).toMatchObject({operation_state:'succeeded',message_id:'message-1',sent_saved_draft:true});
    expect(JSON.stringify(status)).not.toMatch(/PRIVATE BODY|test@example.com/);
    expect(await app.call('gmail_get_operation_status',{tool:'gmail_send_draft',idempotency_key:'missing'}))
      .toEqual({status:'ok',operation_state:'not_found'});
  });
  it('same draft concurrent keys dispatch at most one request', async () => {
    const {app,api}=setup();await draft(app);
    const results=await Promise.all([app.call('gmail_send_draft',send),app.call('gmail_send_draft',{...send,idempotency_key:'other'})]);
    expect(results.some(value=>value.status==='sent')).toBe(true);expect(api.sendDraft).toHaveBeenCalledTimes(1);
  });
  it('reopens history with resource reservations intact', async () => {
    const dir=mkdtempSync(join(tmpdir(),'draft-send-'));cleanup.push(()=>rmSync(dir,{recursive:true,force:true}));
    const path=join(dir,'ops.sqlite');const first=setup('account',path);await draft(first.app);await first.app.call('gmail_send_draft',send);
    first.operations.close();const second=setup('account',path);
    expect((await second.app.call('gmail_send_draft',{...send,idempotency_key:'after-restart'})).idempotency_replayed).toBe(true);
    expect(second.api.sendDraft).not.toHaveBeenCalled();
  });
  it('uses Gmail write scope for send and read scope for status', () => {
    expect(requiredScope('gmail_send_draft',{},false)).toBe('mcp:write:gmail');
    expect(requiredScope('gmail_send_draft',{dry_run:true},false)).toBe('mcp:read');
    expect(requiredScope('gmail_get_operation_status',{},false)).toBe('mcp:read');
  });
});
describe('Gmail draft endpoint without live Google',()=>{
  beforeAll(()=>nock.disableNetConnect()); afterAll(()=>nock.enableNetConnect());
  afterEach(()=>{expect(nock.isDone()).toBe(true);nock.cleanAll();});
  const session={namespace:'account',accessToken:'TEST',scopes:[]};
  it('uses drafts.send with existing ID and exact approved raw content', async()=>{
    nock('https://gmail.googleapis.com').post('/gmail/v1/users/me/drafts/send',{id:'draft-1',message:{raw:'RAW'}})
      .reply(200,{id:'message-1',threadId:'thread-1'});
    expect(await new GoogleWorkspace(config).sendDraft(session,'draft-1','RAW'))
      .toMatchObject({status:'sent',draft_id:'draft-1',message_id:'message-1',sent_saved_draft:true});
  });
  it('does not retry a 500 or missing message reference',async()=>{
    nock('https://gmail.googleapis.com').post('/gmail/v1/users/me/drafts/send').reply(500,{});
    await expect(new GoogleWorkspace(config).sendDraft(session,'draft-1','RAW')).rejects.toMatchObject({code:'OUTCOME_UNKNOWN'});
    nock('https://gmail.googleapis.com').post('/gmail/v1/users/me/drafts/send').reply(200,{});
    await expect(new GoogleWorkspace(config).sendDraft(session,'draft-1','RAW')).rejects.toMatchObject({code:'OUTCOME_UNKNOWN'});
  });
});
