import Database from 'better-sqlite3';
import { chmodSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { AppError, unknownOutcome } from '../errors.js';
import type { WriteTool } from '../policy/write-policy.js';

export function payloadHash(payload: unknown): string {
  const canonical = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(canonical);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value)
      .filter(([, v]) => v !== undefined).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, canonical(v)]));
    return value;
  };
  return createHash('sha256').update(JSON.stringify(canonical(payload))).digest('hex');
}
interface Row { id: string; namespace: string; tool: WriteTool; caller_key: string | null; hash: string; state: string;
  result: string | null; error_code: string | null; owner: string; lease_until: number }
export type Claim = { id: string; replay?: Record<string, unknown> };

export class Operations {
  readonly db: Database.Database;
  private readonly owner = randomUUID();
  constructor(path: string, private readonly clock: () => number = Date.now, private readonly leaseMs = 60000) {
    if (path !== ':memory:') { mkdirSync(dirname(path), { recursive: true, mode: 0o700 }); }
    this.db = new Database(path);
    this.db.pragma('busy_timeout = 5000');
    this.db.pragma('foreign_keys = ON');
    if (path !== ':memory:') {
      chmodSync(path, 0o600);
      this.db.pragma('journal_mode = WAL');
    }
    const version = this.db.pragma('user_version', { simple: true });
    if (version !== 0 && version !== 1 && version !== 2) { this.db.close(); throw new AppError('INTERNAL_ERROR', 'Unsupported operational database version.'); }
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS operations (
        id TEXT PRIMARY KEY, namespace TEXT NOT NULL, tool TEXT NOT NULL, caller_key TEXT,
        hash TEXT NOT NULL, state TEXT NOT NULL, result TEXT, error_code TEXT,
        owner TEXT NOT NULL, lease_until INTEGER NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
        UNIQUE(namespace, tool, caller_key)
      );
      CREATE TABLE IF NOT EXISTS send_reservations (
        operation_id TEXT PRIMARY KEY REFERENCES operations(id), namespace TEXT NOT NULL,
        reserved_at INTEGER NOT NULL, status TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS send_window ON send_reservations(namespace, reserved_at);
      CREATE TABLE IF NOT EXISTS draft_sends (
        namespace TEXT NOT NULL, draft_id TEXT NOT NULL,
        operation_id TEXT NOT NULL REFERENCES operations(id), hash TEXT NOT NULL,
        PRIMARY KEY(namespace, draft_id)
      );
      PRAGMA user_version = 2;
    `);
  }
  createdDocument(namespace: string, id: string): boolean {
    return !!this.db.prepare(`SELECT 1 FROM operations WHERE namespace=? AND tool='google_docs_create_document'
      AND state='succeeded' AND json_extract(result, '$.document_id')=?`).get(namespace, id);
  }
  close() { this.db.close(); }
  private transaction<T>(fn: () => T): T { return this.db.transaction(fn).immediate(); }
  claim(namespace: string, tool: WriteTool, key: string | undefined, hash: string, draftId?: string): Claim {
    return this.transaction(() => {
      const now = this.clock();
      const row = key ? this.db.prepare('SELECT * FROM operations WHERE namespace=? AND tool=? AND caller_key=?').get(namespace, tool, key) as Row | undefined : undefined;
      if (row) {
        if (row.hash !== hash) throw new AppError('CONFLICT', 'Idempotency key was already used with different content or target.');
        if (row.state === 'succeeded') return { id: row.id, replay: JSON.parse(row.result!) as Record<string, unknown> };
        if (row.state === 'uncertain') throw unknownOutcome();
        if (row.state === 'dispatching') {
          // No takeover after possible dispatch, regardless of whether an owner is alive.
          if (row.lease_until > now) throw new AppError('CONFLICT', 'An action with this key is still in progress.');
          throw unknownOutcome();
        }
        if (row.state === 'failed') throw new AppError((row.error_code ?? 'INTERNAL_ERROR') as AppError['code'], 'This key has a recorded definitive failure. Correct the issue and use a new key for an authorized new attempt.');
        if (row.lease_until > now) throw new AppError('CONFLICT', 'An action with this key is still in progress.');
        // Expired pre-dispatch claims can be fenced and taken over safely.
        this.db.prepare('UPDATE operations SET owner=?, lease_until=?, updated_at=? WHERE id=? AND state=?').run(this.owner, now + this.leaseMs, now, row.id, 'claimed');
        return { id: row.id };
      }
      if (draftId) {
        const resource = this.db.prepare('SELECT operation_id,hash FROM draft_sends WHERE namespace=? AND draft_id=?').get(namespace, draftId) as { operation_id: string; hash: string } | undefined;
        if (resource) {
          if (resource.hash !== hash) throw new AppError('CONFLICT', 'This draft was already reserved for different approved content.');
          const previous = this.db.prepare('SELECT * FROM operations WHERE id=?').get(resource.operation_id) as Row;
          if (previous.state === 'succeeded') return { id: previous.id, replay: JSON.parse(previous.result!) as Record<string, unknown> };
          if (previous.state === 'dispatching' || previous.state === 'uncertain') throw unknownOutcome();
          throw new AppError('CONFLICT', 'This draft already has a recorded operation. Inspect its status; a new key cannot bypass it.');
        }
      }
      const id = randomUUID();
      this.db.prepare('INSERT INTO operations (id,namespace,tool,caller_key,hash,state,owner,lease_until,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)')
        .run(id, namespace, tool, key ?? null, hash, 'claimed', this.owner, now + this.leaseMs, now, now);
      if (draftId) this.db.prepare('INSERT INTO draft_sends VALUES (?,?,?,?)').run(namespace, draftId, id, hash);
      return { id };
    });
  }
  draftHash(namespace: string, draftId: string): string | undefined {
    const row = this.db.prepare(`SELECT hash FROM operations WHERE namespace=? AND tool='gmail_create_draft'
      AND state='succeeded' AND json_extract(result,'$.draft_id')=?`).get(namespace, draftId) as {hash: string} | undefined;
    return row?.hash;
  }
  operationStatus(namespace: string, tool: string, key: string): Record<string, unknown> {
    const row = this.db.prepare('SELECT * FROM operations WHERE namespace=? AND tool=? AND caller_key=?').get(namespace, tool, key) as Row | undefined;
    if (!row) return { status: 'ok', operation_state: 'not_found' };
    const result = row.result ? JSON.parse(row.result) as Record<string, unknown> : {};
    const references = Object.fromEntries(['draft_id','message_id','thread_id','sent_saved_draft'].filter(name => name in result).map(name => [name,result[name]]));
    return { status: 'ok', operation_state: row.state, payload_hash: row.hash,
      ...(row.error_code ? {error_code: row.error_code} : {}), ...references };
  }
  dispatch(id: string, maxSends: number, sending: boolean) {
    this.transaction(() => {
      const now = this.clock();
      const row = this.db.prepare('SELECT * FROM operations WHERE id=?').get(id) as Row | undefined;
      if (!row || row.owner !== this.owner || row.state !== 'claimed' || row.lease_until <= now) throw new AppError('CONFLICT', 'Write ownership expired before dispatch; no request was sent.');
      if (sending) {
        const usage = this.db.prepare("SELECT COUNT(*) as count, MIN(reserved_at) as earliest FROM send_reservations WHERE namespace=? AND reserved_at>? AND status!='released'")
          .get(row.namespace, now - 3600000) as { count: number; earliest: number | null };
        if (usage.count >= maxSends) throw new AppError('RATE_LIMITED', `Local send cap reached. Earliest capacity may return at ${new Date((usage.earliest ?? now) + 3600000).toISOString()}.`);
        this.db.prepare("INSERT INTO send_reservations VALUES (?,?,?,'reserved')").run(id, row.namespace, now);
      }
      this.db.prepare("UPDATE operations SET state='dispatching', lease_until=?, updated_at=? WHERE id=? AND owner=?").run(now + this.leaseMs, now, id, this.owner);
    });
  }
  succeed(id: string, result: Record<string, unknown>) {
    this.transaction(() => {
      const changed = this.db.prepare("UPDATE operations SET state='succeeded', result=?, updated_at=? WHERE id=? AND owner=? AND state='dispatching'")
        .run(JSON.stringify(result), this.clock(), id, this.owner).changes;
      if (changed !== 1) throw new Error('Cannot persist operation result');
      this.db.prepare("UPDATE send_reservations SET status='consumed' WHERE operation_id=?").run(id);
    });
  }
  fail(id: string, error: AppError, uncertain: boolean) {
    this.transaction(() => {
      this.db.prepare("UPDATE operations SET state=?, error_code=?, updated_at=? WHERE id=? AND owner=? AND state IN ('claimed','dispatching')")
        .run(uncertain ? 'uncertain' : 'failed', error.code, this.clock(), id, this.owner);
      if (!uncertain) this.db.prepare("UPDATE send_reservations SET status='released' WHERE operation_id=?").run(id);
    });
  }
}
