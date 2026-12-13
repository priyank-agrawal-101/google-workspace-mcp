import { z } from 'zod';

const address = z.string().max(254).describe('Bare email address, without a display name.');
export const emailFields = {
  to: z.array(address).min(1).max(1000).describe('Recipients; at least one is required.'),
  subject: z.string().max(100000).describe('Plain-text subject, without CR or LF.'),
  body: z.string().max(100000000).describe('Plain-text UTF-8 body.'),
  cc: z.array(address).max(1000).optional(),
  bcc: z.array(address).max(1000).optional(),
  reply_to: address.optional(),
  dry_run: z.boolean().optional().describe('Preview only; global DRY_RUN always overrides false.'),
  idempotency_key: z.string().trim().min(1).max(200).optional().describe('Stable key for this exact live action; reuse on retry.'),
};
export const draftSchema = z.object({ ...emailFields,
  confirm_create_draft: z.boolean().optional().describe('Must be true for a live draft after user authorization.') }).strict();
export const sendSchema = z.object({ ...emailFields,
  confirm_send: z.boolean().optional().describe('Must be true for live delivery after user approval of recipients, subject, and body.') }).strict();
export type EmailInput = z.infer<typeof sendSchema> & { confirm_create_draft?: boolean };

export const sendDraftSchema = z.object({ ...emailFields,
  draft_id: z.string().min(1).max(200).regex(/^[A-Za-z0-9_-]+$/),
  idempotency_key: z.string().trim().min(1).max(200),
  confirm_send: z.boolean().optional(),
}).strict();
export const operationStatusSchema = z.object({
  tool: z.enum(['gmail_create_draft', 'gmail_send_draft']),
  idempotency_key: z.string().trim().min(1).max(200),
}).strict();
