import { afterEach, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { startHttpServer } from '../../src/http/server.js';
import { createHash, randomBytes } from 'node:crypto';
import { loadConfig } from '../../src/config.js';
import { VisitorEmail, initializeVisitorStore, indiaDay, createVisitorMcp } from '../../src/m3-report-email.js';

const cleanup: (() => void)[] = [];
afterEach(() => { cleanup.splice(0).reverse().forEach(fn => fn()); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
function setup() {
  const root = mkdtempSync(join(tmpdir(), 'm3-visitor-'));
  cleanup.push(() => rmSync(root, {recursive: true, force: true}));
  const path = join(root, 'visitor.sqlite');
  initializeVisitorStore(path);
  const env = {M3_VISITOR_EMAIL_ENABLED: 'true', M3_VISITOR_DB: path,
    M3_VISITOR_PUBLIC_ORIGIN: 'https://m3-weekly-pulse-groww.vercel.app',
    M3_VISITOR_HASH_SECRET: randomBytes(32).toString('hex'), M3_VISITOR_SENDER_EMAIL: 'owner@example.com'};
  const config = loadConfig({LOG_LEVEL: 'silent'}); // All original owner write gates remain disabled.
  const api = {sendEmail: vi.fn(async () => ({status: 'sent', message_id: 'message-1'})),
    createDraft: vi.fn(async () => ({})), sendDraft: vi.fn(async () => ({})),
    createDocument: vi.fn(async () => ({})), getDocument: vi.fn(async () => ({document_id:'id',document_title:'title',document_url:'url',tabs:[]})),
    readDocument: vi.fn(async () => ({document_id:'id',document_title:'title',document_url:'url',tabs:[],text:'',end_index:1,replaceable:true})),
    replaceText: vi.fn(async () => ({})), appendText: vi.fn(async () => ({}))};
  const auth = {authorize: vi.fn(async () => ({namespace:'account',accessToken:'not-real',scopes:[],email:'owner@example.com'})),
    status: vi.fn(async () => ({}))};
  let now = Date.parse('2026-12-13T18:29:59Z');
  const lane = new VisitorEmail(config, env, {api, auth, now: () => now});
  cleanup.push(() => { if (lane.db.open) lane.close(); });
  const args = (recipient='visitor@example.com') => ({recipient,week:'2026-W49', markdown:'# Exact report',
    report_version: createHash('sha256').update('2026-W49\n# Exact report').digest('hex'),
    day: indiaDay(now), operation_key: randomBytes(32).toString('base64url')});
  return {lane,api,args,env,config,auth,advance: () => {now += 1000;}};
}

it('caps four concurrent requests at three provider dispatches', async () => {
  const {lane,api,args}=setup();
  const results = await Promise.all([0,1,2,3].map(n => lane.send(args(`visitor${n}@example.com`))));
  expect(api.sendEmail).toHaveBeenCalledTimes(3);
  expect(results.filter(r => r.operation_state === 'succeeded')).toHaveLength(3);
  expect(results.filter(r => r.no_send === true)).toHaveLength(1);
});
it('deduplicates concurrent requests and new operation keys', async () => {
  const {lane,api,args}=setup();
  const request=args();
  await Promise.all([lane.send(request),lane.send(request),lane.send(args())]);
  expect(api.sendEmail).toHaveBeenCalledTimes(1);
  expect(lane.status(request.operation_key).operation_state).toBe('succeeded');
});
it('allows repeat delivery on the next India day and refuses stale-day dispatch', async () => {
  const {lane,api,args,advance}=setup();
  await lane.send(args());
  const stale = args('other@example.com');
  advance();
  expect((await lane.send(stale)).no_send).toBe(true);
  await lane.send(args());
  await lane.send(args("other@example.com"));
  expect(api.sendEmail).toHaveBeenCalledTimes(3);
});
it('preserves uncertain dispatches and refuses new-key duplicates across days', async () => {
  const {lane,api,args,advance,config,env,auth}=setup();
  api.sendEmail.mockRejectedValueOnce(new Error('timeout'));
  const request=args();
  expect((await lane.send(request)).operation_state).toBe('uncertain');
  advance();
  expect((await lane.send(args())).operation_state).toBe('uncertain');
  lane.close();
  const restarted = new VisitorEmail(config, env, {api, auth});
  cleanup.push(() => restarted.close());
  expect(restarted.status(request.operation_key).operation_state).toBe('uncertain');
  await restarted.send(args());
  expect(api.sendEmail).toHaveBeenCalledTimes(1);
});
it('validates exact report content and owner sender without touching owner gates', async () => {
  const {lane,api,args,config,auth}=setup();
  await expect(lane.send({...args(),markdown:'forged'})).rejects.toThrow('version');
  await expect(lane.send({...args(),recipient:'visitor@example.com\r\nBcc:bot@example.com'})).rejects.toThrow();
  auth.authorize.mockResolvedValueOnce({namespace:'account',accessToken:'not-real',scopes:[],email:'other@example.com'});
  await expect(lane.ready()).rejects.toThrow('sender');
  expect(api.sendEmail).not.toHaveBeenCalled();
  expect(config.allowedAddresses).toEqual([]);
  expect(config.sendEnabled).toBe(false);
  expect(config.dryRun).toBe(true);
  expect(createVisitorMcp(config,{})).toBe(null);
});
it('never initializes a missing persistent store or reuses a weak capability token', () => {
  const {config,env}=setup();
  expect(() => new VisitorEmail(config,{...env,M3_VISITOR_DB:'/missing/visitor.sqlite'})).toThrow();
  expect(() => createVisitorMcp(config,{...env,M3_VISITOR_MCP_TOKEN:'weak'})).toThrow();
});

it('isolates its HTTP token and MCP tools from the owner endpoint', async () => {
  const {env,auth,api,args} = setup();
  const ownerToken = randomBytes(32).toString('base64url');
  const visitorToken = randomBytes(32).toString('base64url');
  for (const [key,value] of Object.entries({...env,M3_VISITOR_MCP_TOKEN: visitorToken})) vi.stubEnv(key,value);
  const config = loadConfig({MCP_TRANSPORT:'streamable-http',MCP_AUTH_MODE:'bearer',MCP_BEARER_TOKEN:ownerToken,
    CREDENTIAL_STORE:'encrypted-file',CREDENTIAL_ENCRYPTION_KEY:randomBytes(32).toString('base64'),
    APP_DATA_DIR:dirname(env.M3_VISITOR_DB),MCP_PUBLIC_URL:'http://127.0.0.1:3000/mcp',LOG_LEVEL:'silent'});
  config.http!.port=0;
  const handle=await startHttpServer(config,{auth,api});
  const address=handle.server.address();
  const root=`http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
  const client = new Client({name:'visitor-test',version:'1.0.0'});
  try {
    for (const token of ['',ownerToken]) expect((await fetch(root+'/m3/mcp',{method:'POST',headers:{Authorization:'Bearer '+token},body:'{}'})).status).toBe(401);
    expect((await fetch(root+'/mcp',{method:'POST',headers:{Authorization:'Bearer '+visitorToken},body:'{}'})).status).toBe(401);
    await client.connect(new StreamableHTTPClientTransport(new URL(root+'/m3/mcp'),{requestInit:{headers:{Authorization:'Bearer '+visitorToken}}}));
    expect((await client.listTools()).tools.map(tool=>tool.name).sort()).toEqual(['report_email_ready','report_email_send','report_email_status']);
    expect((await client.callTool({name:'report_email_ready',arguments:{}})).structuredContent).toEqual({ready:true});
    const request={...args(),day:indiaDay(Date.now())};
    const result=await client.callTool({name:'report_email_send',arguments:request});
    expect(result.structuredContent).toMatchObject({operation_state:'succeeded',report_version:request.report_version});
    expect(api.sendEmail).toHaveBeenCalledTimes(1);
    expect((await client.callTool({name:'report_email_status',arguments:{operation_key:request.operation_key}})).structuredContent).toMatchObject({operation_state:'succeeded'});
  } finally {await client.close();await handle.close();}
});

it('verifies Gmail profile identity when token information omits email', async () => {
  const {lane,auth}=setup();
  auth.authorize.mockResolvedValue({namespace:'account',accessToken:'not-real',scopes:[],email:''});
  const profile=vi.fn<typeof fetch>(async () => new Response(JSON.stringify({emailAddress:'owner@example.com'}),{headers:{'Content-Type':'application/json'}}));
  vi.stubGlobal('fetch',profile);
  expect(await lane.ready()).toEqual({ready:true});
  expect(profile.mock.calls[0]?.[0]).toBe('https://gmail.googleapis.com/gmail/v1/users/me/profile?fields=emailAddress');
  profile.mockResolvedValueOnce(new Response(JSON.stringify({emailAddress:'other@example.com'})));
  await expect(lane.ready()).rejects.toThrow('sender');
});
