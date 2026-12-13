/** Isolated M3 capability. Owner MCP tools, gates and allowlists stay unchanged. */
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { openSync, closeSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { z } from 'zod';
import { McpServer, createMcpHandler } from '@modelcontextprotocol/server';
import { toNodeHandler } from '@modelcontextprotocol/node';
import type { Config } from './config.js';
import { GoogleAuth, type AuthProvider, type AuthSession } from './auth/oauth.js';
import { createCredentialStore } from './auth/store-factory.js';
import { GoogleWorkspace, type WorkspaceApi } from './google/workspace.js';
import { prepareEmail, composeEmail } from './preparation/email.js';
import { validateAddress } from './address.js';
import { mcpResult } from './server.js';

export const visitorSchema = z.object({
  recipient: z.string().max(254), week: z.string().regex(/^\d{4}-W\d{2}$/),
  report_version: z.string().regex(/^[a-f0-9]{64}$/), markdown: z.string().min(1).max(16000),
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), operation_key: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
}).strict();
export const statusSchema = z.object({ operation_key: z.string().regex(/^[A-Za-z0-9_-]{43}$/) }).strict();
type Request = z.infer<typeof visitorSchema>;
interface Row { key: string; day: string; recipient_hash: string; version: string; payload_hash: string;
  state: string; message_id: string | null; created: number; updated: number }
export function indiaDay(now: number): string {
  return new Date(now + 330 * 60000).toISOString().slice(0, 10);
}
export function initializeVisitorStore(path: string): void {
  closeSync(openSync(path, 'wx', 0o600));
  const db = new Database(path);
  try {
    db.exec(`CREATE TABLE visitor_meta(version INTEGER NOT NULL); INSERT INTO visitor_meta VALUES(1);
      CREATE TABLE visitor_deliveries(key TEXT PRIMARY KEY, day TEXT NOT NULL, recipient_hash TEXT NOT NULL,
      version TEXT NOT NULL, payload_hash TEXT NOT NULL, state TEXT NOT NULL, message_id TEXT,
      created INTEGER NOT NULL, updated INTEGER NOT NULL, UNIQUE(day, recipient_hash, version));`);
  } finally { db.close(); }
}

export class VisitorEmail {
  readonly db: Database.Database;
  private readonly api: WorkspaceApi;
  private readonly auth: AuthProvider;
  constructor(private readonly config: Config, private readonly env = process.env,
    deps: { api?: WorkspaceApi; auth?: AuthProvider; now?: () => number } = {}) {
    this.api = deps.api ?? new GoogleWorkspace(config);
    this.auth = deps.auth ?? new GoogleAuth(config, createCredentialStore(config));
    this.now = deps.now ?? Date.now;
    if (env.M3_VISITOR_EMAIL_ENABLED !== 'true' || !env.M3_VISITOR_HASH_SECRET || env.M3_VISITOR_HASH_SECRET.length < 32)
      throw new Error('Visitor email must be deliberately configured.');
    const origin = new URL(env.M3_VISITOR_PUBLIC_ORIGIN ?? '');
    if (origin.protocol !== 'https:' || origin.origin !== env.M3_VISITOR_PUBLIC_ORIGIN)
      throw new Error('An exact HTTPS public report origin is required.');
    if (!env.M3_VISITOR_SENDER_EMAIL) throw new Error('An exact owner sender address is required.');
    validateAddress(env.M3_VISITOR_SENDER_EMAIL);
    const path = env.M3_VISITOR_DB || join(config.dataDir, 'm3-visitor-email.sqlite3');
    this.db = new Database(path, { fileMustExist: true });
    this.db.pragma('busy_timeout = 5000');
    if ((this.db.prepare('SELECT version FROM visitor_meta').get() as {version: number})?.version !== 1)
      throw new Error('Invalid visitor ledger.');
    chmodSync(path, 0o600);
  }
  private readonly now: () => number;
  close(): void { this.db.close(); }
  private receipt(row: Row): Record<string, unknown> {
    return { operation_state: row.state, report_version: row.version,
      ...(row.message_id ? { message_id: row.message_id } : {}), ...(row.state === 'failed' ? {no_send: true} : {}) };
  }
  status(key: string): Record<string, unknown> {
    const row = this.db.prepare('SELECT * FROM visitor_deliveries WHERE key=?').get(key) as Row | undefined;
    return row ? this.receipt(row) : { operation_state: 'not_found' };
  }
  private async assertSender(session: AuthSession): Promise<void> {
    let email = session.email;
    if (!email) {
      // Gmail compose already permits this bounded profile read; no new OAuth scope.
      const result = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/profile?fields=emailAddress', {
        headers: {Authorization: 'Bearer ' + session.accessToken}, redirect: 'error',
        signal: AbortSignal.timeout(this.config.requestTimeoutMs),
      });
      if (!result.ok) throw new Error('Cannot verify the connected Gmail identity.');
      const profile = await result.json() as {emailAddress?: string};
      email = profile.emailAddress;
    }
    if (email?.toLowerCase() !== this.env.M3_VISITOR_SENDER_EMAIL?.toLowerCase())
      throw new Error('Connected sender does not match the configured owner.');
  }
  async ready(): Promise<Record<string, unknown>> {
    const session = await this.auth.authorize('gmail_send_email');
    await this.assertSender(session);
    this.db.prepare('SELECT version FROM visitor_meta').get();
    return { ready: true };
  }
  async send(input: Request): Promise<Record<string, unknown>> {
    const args = visitorSchema.parse(input);
    const recipient = validateAddress(args.recipient);
    const version = createHash('sha256').update(args.week + '\n' + args.markdown).digest('hex');
    if (version !== args.report_version) throw new Error('Report version mismatch.');
    const weekNumber = Number(args.week.slice(-2));
    if (weekNumber < 1 || weekNumber > 53) throw new Error('Invalid report week.');
    const hash = createHash('sha256').update(JSON.stringify(args)).digest('hex');
    const existing = this.db.prepare('SELECT * FROM visitor_deliveries WHERE key=?').get(args.operation_key) as Row | undefined;
    if (existing) {
      if (existing.payload_hash !== hash) throw new Error('Operation key conflict.');
      return this.receipt(existing); // dispatching/uncertain are never retried.
    }
    // Refresh credentials and compose before committing any provider-dispatch reservation.
    const session = await this.auth.authorize('gmail_send_email');
    await this.assertSender(session);
    const email = prepareEmail({to: [recipient], subject: `Groww Weekly Review Pulse | ${args.week}`,
      body: `${args.markdown}\n\nView this report: ${this.env.M3_VISITOR_PUBLIC_ORIGIN}/reports/${args.week}`},
      { ...this.config, maxRecipients: 1 });
    const raw = await composeEmail(email);
    const recipientHash = createHmac('sha256', this.env.M3_VISITOR_HASH_SECRET!).update(recipient.toLowerCase()).digest('hex');
    const claim = this.db.transaction(() => {
      const now = this.now(), day = indiaDay(now);
      this.db.prepare("DELETE FROM visitor_deliveries WHERE updated<? AND state IN ('succeeded','failed')")
        .run(now - 30 * 86400000);
      const prior = this.db.prepare('SELECT * FROM visitor_deliveries WHERE key=?').get(args.operation_key) as Row | undefined;
      if (prior) {
        if (prior.payload_hash !== hash) throw new Error('Operation key conflict.');
        return this.receipt(prior);
      }
      const duplicate = this.db.prepare(`SELECT * FROM visitor_deliveries WHERE recipient_hash=? AND version=?
        AND (day=? OR state IN ('dispatching','uncertain')) ORDER BY created DESC LIMIT 1`)
        .get(recipientHash, version, day) as Row | undefined;
      if (duplicate) return this.receipt(duplicate);
      const usage = this.db.prepare("SELECT count(*) AS count FROM visitor_deliveries WHERE day=? AND state!='failed'")
        .get(day) as {count: number};
      const failed = day !== args.day || usage.count >= 3;
      this.db.prepare('INSERT INTO visitor_deliveries VALUES(?,?,?,?,?,?,?,?,?)').run(args.operation_key, day !== args.day ? args.day : day,
        recipientHash, version, hash, failed ? 'failed' : 'dispatching', null, now, now);
      return failed ? {operation_state: 'failed', report_version: version, no_send: true} : null;
    }).immediate();
    if (claim) return claim;
    try {
      const result = await this.api.sendEmail(session, raw); // exactly one provider call; no automatic retry.
      if (result.status !== 'sent' || typeof result.message_id !== 'string' || !result.message_id)
        throw new Error('Unconfirmed Gmail result.');
      this.db.prepare("UPDATE visitor_deliveries SET state='succeeded',message_id=?,updated=? WHERE key=?")
        .run(result.message_id, this.now(), args.operation_key);
    } catch {
      try { this.db.prepare("UPDATE visitor_deliveries SET state='uncertain',updated=? WHERE key=?")
        .run(this.now(), args.operation_key); } catch { /* durable dispatching marker still fences retries */ }
    }
    return this.status(args.operation_key);
  }
}

export function createVisitorMcp(config: Config, env = process.env, deps: {auth?: AuthProvider; api?: WorkspaceApi} = {}) {
  if (env.M3_VISITOR_EMAIL_ENABLED !== 'true') return null;
  const token = env.M3_VISITOR_MCP_TOKEN;
  if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token) || token === config.http?.bearerToken || token === config.http?.adminToken)
    throw new Error('Visitor capability requires a distinct private 32-byte token.');
  const lane = new VisitorEmail(config, env, deps);
  const handler = createMcpHandler(() => {
    const server = new McpServer({name: 'm3-report-email', version: '1.0.0'}, {capabilities: {tools: {}}});
    server.registerTool('report_email_ready', {description: 'Check dedicated report-email readiness.', inputSchema: z.object({}).strict()},
      async () => { try { return mcpResult(await lane.ready()); } catch { return mcpResult({ready: false}); } });
    server.registerTool('report_email_status', {description: 'Read a durable opaque operation receipt without content or addresses.', inputSchema: statusSchema},
      async args => mcpResult(lane.status(args.operation_key)));
    server.registerTool('report_email_send', {description: 'Email one exact displayed M3 report. Shared cap: three dispatches per India day. Stable operation key required; uncertain writes never retry.', inputSchema: visitorSchema},
      async args => { try { return mcpResult(await lane.send(args)); } catch { return mcpResult({operation_state: 'uncertain'}); } });
    return server;
  }, {legacy: 'stateless', responseMode: 'json', maxRequestBodySize: 24000,
    onerror: () => {}, logger: {debug: () => {}, warn: () => {}}});
  const node = toNodeHandler(handler, {maxRequestBodySize: 24000, onerror: () => {}});
  return {
    handle: async (req: Parameters<typeof node>[0], res: Parameters<typeof node>[1]) => {
      const supplied = Buffer.from(typeof req.headers.authorization === 'string' ? req.headers.authorization : ''), expected = Buffer.from('Bearer ' + token);
      if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
        res.writeHead(401, {'Content-Type': 'application/json', 'Cache-Control': 'no-store'});
        res.end(JSON.stringify({error: 'UNAUTHORIZED'})); return;
      }
      await node(req, res);
    },
    close: async () => { await handler.close(); lane.close(); },
  };
}
