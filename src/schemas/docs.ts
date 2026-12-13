import { z } from 'zod';

export const documentFields = {
  document_id: z.string().min(1).max(2048).describe('Google Doc ID or https://docs.google.com/document/d/ID/... URL.'),
  tab_id: z.string().min(1).max(200).optional().describe('Target document tab ID; omit for the Google API default tab.'),
};
export const infoSchema = z.object(documentFields).strict();
export const appendSchema = z.object({ ...documentFields,
  text: z.string().min(1).max(100000000).describe('Plain text to append; cannot be whitespace-only.'),
  separator: z.enum(['none', 'newline', 'blank_line']).default('blank_line').describe('Prefix with zero, one, or two newline characters.'),
  confirm_append: z.boolean().optional().describe('Must be true for live append after user approval of target and text.'),
  dry_run: z.boolean().optional(),
  idempotency_key: z.string().trim().min(1).max(200).optional(),
}).strict();
export type AppendInput = z.infer<typeof appendSchema>;

const operationKey = z.string().trim().min(1).max(200);
export const createSchema = z.object({
  title: z.string().trim().min(1).max(200).refine(value => Array.from(value).every(char => char.codePointAt(0)! >= 32)),
  dry_run: z.boolean().optional(), confirm_create: z.boolean().optional(),
  idempotency_key: operationKey,
}).strict();
export const replaceSchema = z.object({ ...documentFields,
  text: z.string().min(1).max(100000),
  required_revision_id: z.string().min(1).max(200),
  dry_run: z.boolean().optional(), confirm_replace: z.boolean().optional(),
  idempotency_key: operationKey,
}).strict();
