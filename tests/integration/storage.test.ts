import { describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { Operations, payloadHash } from '../../src/persistence/operations.js';
import { WriteCoordinator } from '../../src/policy/write-coordinator.js';
import { AppError } from '../../src/errors.js';

describe('durable operations', () => {
  it('unique claims, mismatches, in-progress conflicts and restart recovery', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mcp-storage-')), path = join(dir, 'operations.sqlite');
    let now = 1000;
    const first = new Operations(path, () => now, 100);
    const second = new Operations(path, () => now, 100);
    try {
      const claim = first.claim('account', 'gmail_send_email', 'key', 'hash');
      expect(() => second.claim('account', 'gmail_send_email', 'key', 'hash')).toThrow('in progress');
      expect(() => second.claim('account', 'gmail_send_email', 'key', 'different')).toThrow('different');
      now += 101;
      const takeover = second.claim('account', 'gmail_send_email', 'key', 'hash');
      expect(takeover.id).toBe(claim.id);
      expect(() => first.dispatch(claim.id, 20, true)).toThrow('ownership');
      second.dispatch(takeover.id, 20, true);
      expect(() => first.claim('account', 'gmail_send_email', 'key', 'hash')).toThrow('in progress');
      now += 101;
      expect(() => first.claim('account', 'gmail_send_email', 'key', 'hash')).toThrow('may have completed');
      expect(first.db.prepare('SELECT state FROM operations').get()).toEqual({ state: 'dispatching' });
    } finally { first.close(); second.close(); rmSync(dir, { recursive: true, force: true }); }
  });
  it('persists successful results across connections and separates accounts/tools', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mcp-storage-')), path = join(dir, 'operations.sqlite');
    const first = new Operations(path);
    const claim = first.claim('account', 'gmail_send_email', 'key', 'hash');
    first.dispatch(claim.id, 20, true); first.succeed(claim.id, { status: 'sent', message_id: '1' }); first.close();
    const second = new Operations(path);
    try {
      expect(second.claim('account', 'gmail_send_email', 'key', 'hash').replay).toEqual({ status: 'sent', message_id: '1' });
      expect(second.claim('another-account', 'gmail_send_email', 'key', 'hash').replay).toBeUndefined();
      expect(second.claim('account', 'gmail_create_draft', 'key', 'hash').replay).toBeUndefined();
    } finally { second.close(); rmSync(dir, { recursive: true, force: true }); }
  });
  it('retains uncertain quota and releases definitive rejection quota', () => {
    let now = 1000; const ops = new Operations(':memory:', () => now);
    try {
      const a = ops.claim('account', 'gmail_send_email', 'a', 'hash'); ops.dispatch(a.id, 1, true);
      ops.fail(a.id, new AppError('OUTCOME_UNKNOWN', 'unknown'), true);
      const b = ops.claim('account', 'gmail_send_email', 'b', 'hash');
      expect(() => ops.dispatch(b.id, 1, true)).toThrow('send cap');
      now += 3600001;
      const c = ops.claim('account', 'gmail_send_email', 'c', 'hash'); ops.dispatch(c.id, 1, true);
      ops.fail(c.id, new AppError('PERMISSION_DENIED', 'rejected'), false);
      const d = ops.claim('account', 'gmail_send_email', 'd', 'hash'); expect(() => ops.dispatch(d.id, 1, true)).not.toThrow();
    } finally { ops.close(); }
  });
  it('never redelivers after successful Google response cannot be persisted', async () => {
    const ops = new Operations(':memory:'); const coordinator = new WriteCoordinator(() => ops, 20);
    const write = vi.fn(async () => ({ status: 'sent', message_id: '1' }));
    const save = vi.spyOn(ops, 'succeed').mockImplementation(() => { throw new Error('disk full'); });
    const options = { namespace: 'account', tool: 'gmail_send_email' as const, key: 'key', payload: { body: 'PRIVATE' }, write };
    try {
      await expect(coordinator.execute(options)).rejects.toMatchObject({ code: 'OUTCOME_UNKNOWN' });
      await expect(coordinator.execute(options)).rejects.toMatchObject({ code: 'OUTCOME_UNKNOWN' });
      expect(write).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(ops.db.prepare('SELECT * FROM operations').all())).not.toContain('PRIVATE');
    } finally { save.mockRestore(); ops.close(); }
  });
  it('blocks simultaneous keyed writes before the adapter dispatches twice', async () => {
    const ops = new Operations(':memory:'); const coordinator = new WriteCoordinator(() => ops, 20);
    let release!: () => void;
    const hold = new Promise<void>(r => { release = r; });
    const write = vi.fn(async () => { await hold; return { status: 'sent' }; });
    const options = { namespace: 'account', tool: 'gmail_send_email' as const, key: 'key', payload: {}, write };
    try {
      const first = coordinator.execute(options);
      await expect(coordinator.execute(options)).rejects.toMatchObject({ code: 'CONFLICT' });
      release(); await first; expect(write).toHaveBeenCalledTimes(1);
    } finally { ops.close(); }
  });
  it('respects the cap across separate processes sharing SQLite', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mcp-race-')), path = join(dir, 'operations.sqlite');
    const initial = new Operations(path); initial.close();
    try {
      const execute = promisify(execFile);
      const workers = Array.from({ length: 6 }, (_, i) => execute(process.execPath, ['--import', 'tsx', resolve('tests/fixtures/reserve.ts'), path, String(i)]));
      const results = await Promise.all(workers);
      expect(results.filter(x => x.stdout.trim() === 'reserved')).toHaveLength(2);
      expect(results.filter(x => x.stdout.trim() === 'RATE_LIMITED')).toHaveLength(4);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  it('hashes changed tabs/separators and omits undefined fields', () => {
    expect(payloadHash({ id: 'ID', tab_id: undefined })).toBe(payloadHash({ id: 'ID' }));
    expect(payloadHash({ id: 'ID', tab_id: 'a' })).not.toBe(payloadHash({ id: 'ID', tab_id: 'b' }));
    expect(payloadHash({ text: '\nhi' })).not.toBe(payloadHash({ text: 'hi' }));
  });
});
