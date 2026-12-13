import type { Config } from '../config.js';
import { AppError } from '../errors.js';
import type { PreparedEmail } from '../preparation/email.js';

export type WriteTool = 'gmail_create_draft' | 'gmail_send_email' | 'gmail_send_draft' | 'google_docs_append_text' | 'google_docs_create_document' | 'google_docs_replace_text';
export type ReadDocumentTool = 'google_docs_get_document_info' | 'google_docs_read_document' | 'gmail_get_operation_status';
export const SEND_SCOPE = 'https://www.googleapis.com/auth/gmail.send';
export const COMPOSE_SCOPE = 'https://www.googleapis.com/auth/gmail.compose';
export const DOCS_SCOPE = 'https://www.googleapis.com/auth/documents';

export function requestedScopes(config: Config): string[] {
  return [...(config.draftEnabled ? [COMPOSE_SCOPE] : config.sendEnabled ? [SEND_SCOPE] : []), DOCS_SCOPE];
}
export function supportsTool(scopes: string[], tool: WriteTool | ReadDocumentTool): boolean {
  return tool.startsWith('google_docs_') ? scopes.includes(DOCS_SCOPE)
    : (tool === 'gmail_create_draft' || tool === 'gmail_send_draft' || tool === 'gmail_get_operation_status') ? scopes.includes(COMPOSE_SCOPE)
      : scopes.includes(SEND_SCOPE) || scopes.includes(COMPOSE_SCOPE);
}
export function gate(config: Config, tool: WriteTool, confirmed?: boolean): void {
  const enabled = tool === 'gmail_create_draft' ? config.draftEnabled : (tool === 'gmail_send_email' || tool === 'gmail_send_draft') ? config.sendEnabled : tool === 'google_docs_create_document' ? config.createEnabled : tool === 'google_docs_replace_text' ? config.replaceEnabled : config.appendEnabled;
  if (!enabled) throw new AppError(tool === 'gmail_create_draft' ? 'DRAFT_DISABLED' : (tool === 'gmail_send_email' || tool === 'gmail_send_draft') ? 'SEND_DISABLED' : tool === 'google_docs_create_document' ? 'CREATE_DISABLED' : tool === 'google_docs_replace_text' ? 'REPLACE_DISABLED' : 'APPEND_DISABLED', 'This live capability is disabled in local configuration.');
  if (confirmed !== true) throw new AppError('CONFIRMATION_REQUIRED', 'Obtain user authorization for the final target and content, then provide the action confirmation flag.');
}
export function checkRecipients(config: Config, email: PreparedEmail) {
  const recipients = [...email.to, ...email.cc, ...email.bcc];
  if (recipients.some(x => !config.allowedAddresses.includes(x) && !config.allowedDomains.includes(x.slice(x.lastIndexOf('@') + 1)))) {
    throw new AppError('POLICY_DENIED', 'Every recipient must match an allowed exact address or domain. Empty allowlists deny live email actions.');
  }
}
export function checkDocument(config: Config, id: string) {
  if (!config.allowedDocuments.includes(id)) throw new AppError('POLICY_DENIED', 'Document is not in DOCS_ALLOWED_DOCUMENT_IDS. Empty allowlists deny live append.');
}
export function diagnostics(checks: (() => void)[]) {
  return checks.flatMap(check => { try { check(); return []; } catch (e) {
    if (e instanceof AppError) return [{ code: e.code, message: e.message }];
    throw e;
  } });
}
