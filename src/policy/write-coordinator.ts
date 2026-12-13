import { AppError, safeError, unknownOutcome } from '../errors.js';
import type { Operations } from '../persistence/operations.js';
import { payloadHash } from '../persistence/operations.js';
import type { WriteTool } from './write-policy.js';

export class WriteCoordinator {
  constructor(private readonly repository: () => Operations, private readonly maxSends: number) {}
  async execute(options: { namespace: string; tool: WriteTool; key?: string; payload: unknown;
    draftId?: string; prepare?: () => Promise<void>; write: () => Promise<Record<string, unknown>> }): Promise<Record<string, unknown>> {
    let operations: Operations;
    try { operations = this.repository(); } catch { throw new AppError('INTERNAL_ERROR', 'Cannot open protected operational storage. No Google write was attempted.'); }
    const claim = operations.claim(options.namespace, options.tool, options.key, payloadHash(options.payload), options.draftId);
    if (claim.replay) return { ...claim.replay, idempotency_replayed: true };
    let dispatched = false;
    try {
      await options.prepare?.();
      operations.dispatch(claim.id, this.maxSends, options.tool === 'gmail_send_email' || options.tool === 'gmail_send_draft');
      dispatched = true;
      const result = await options.write();
      // From this point, a local persistence failure must not become a definitive failure.
      try { operations.succeed(claim.id, result); }
      catch { throw unknownOutcome(); }
      return result;
    } catch (e) {
      const error = dispatched && !(e instanceof AppError) ? unknownOutcome() : safeError(e);
      const uncertain = dispatched && error.code === 'OUTCOME_UNKNOWN';
      try { operations.fail(claim.id, error, uncertain); } catch { /* Durable dispatch marker still prevents redelivery. */ }
      throw error;
    }
  }
}
