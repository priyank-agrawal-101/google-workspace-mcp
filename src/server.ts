import { McpServer, type CallToolResult } from '@modelcontextprotocol/server';
import { z } from 'zod';
import type { Application } from './app.js';
import { draftSchema, sendSchema, sendDraftSchema, operationStatusSchema } from './schemas/email.js';
import { infoSchema, appendSchema, createSchema, replaceSchema } from './schemas/docs.js';

export function mcpResult(value: Record<string, unknown>): CallToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(value) }], structuredContent: value, ...(value.status === 'error' ? { isError: true } : {}) };
}
export function createServer(app: Pick<Application, 'call'>): McpServer {
  const server = new McpServer({ name: 'google-workspace-mcp', version: '0.3.0' }, { capabilities: { tools: {} } });
  server.registerTool('google_auth_status', { description: 'Check connection, granted/missing Google scopes, and local safety settings. Never returns credentials. Example input: {}.',
    inputSchema: z.object({}).strict(), annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true } },
  async () => mcpResult(await app.call('google_auth_status', {})));
  server.registerTool('gmail_create_draft', { description: 'Create a real Gmail draft without delivering email. Global DRY_RUN defaults true. Live creation requires enabled feature, allowed recipients, and confirm_create_draft=true after user authorization. Example: {"to":["test@example.com"],"subject":"MCP","body":"Hello","dry_run":true}.',
    inputSchema: draftSchema, annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true } },
  async args => mcpResult(await app.call('gmail_create_draft', args)));
  server.registerTool('gmail_send_email', { description: 'Send a REAL EMAIL from the connected Gmail account. Obtain user approval of all final recipients, subject and body first. Live send requires EMAIL_SEND_ENABLED, allowlists and confirm_send=true. Use a stable idempotency_key. Unknown outcomes must be inspected before retry. Example: {"to":["test@example.com"],"subject":"MCP","body":"Hello","dry_run":true}.',
    inputSchema: sendSchema, annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true } },
  async args => mcpResult(await app.call('gmail_send_email', args)));
  server.registerTool('google_docs_get_document_info', { description: 'Get accessible Google Doc metadata and tabs, not body text. Accept a document ID or standard Google Docs URL. Example: {"document_id":"DOCUMENT_ID"}.',
    inputSchema: infoSchema, annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true } },
  async args => mcpResult(await app.call('google_docs_get_document_info', args)));
  server.registerTool('google_docs_append_text', { description: 'APPEND plain text to an EXISTING Google Doc; preserves prior content. Obtain user approval of target and exact text first. Live append requires DOCS_APPEND_ENABLED, document allowlist and confirm_append=true. Omitted tab_id uses first tab. Use a stable idempotency_key. Example: {"document_id":"DOCUMENT_ID","text":"Notes","dry_run":true}.',
    inputSchema: appendSchema, annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true } },
  async args => mcpResult(await app.call('google_docs_append_text', args)));
  server.registerTool('google_docs_create_document', {
    description: 'Create an EMPTY private-by-default Google Doc; content is a separate revision-guarded replacement. Requires exact title allowlist, DOCS_CREATE_ENABLED and confirm_create after approval. Stable idempotency_key required. Never changes sharing.',
    inputSchema: createSchema, annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  }, async args => mcpResult(await app.call('google_docs_create_document', args)));
  server.registerTool('google_docs_read_document', {
    description: 'Read bounded paragraph body text and revision from an allowlisted or server-created Doc. Select tab_id for multi-tab documents. Does not verify layout or recipient access; non-text structures mark replaceable=false.',
    inputSchema: infoSchema, annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  }, async args => mcpResult(await app.call('google_docs_read_document', args)));
  server.registerTool('google_docs_replace_text', {
    description: 'DESTRUCTIVELY REPLACE the selected tab plain paragraph body, preserving the mandatory final newline. Requires current required_revision_id, exact target/content approval, confirm_replace, DOCS_REPLACE_ENABLED and stable idempotency_key. No automatic retries. Layout/access require manual verification.',
    inputSchema: replaceSchema, annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
  }, async args => mcpResult(await app.call('google_docs_replace_text', args)));
  server.registerTool('gmail_send_draft', {
    description: 'Send a CONFIRMED server-created Gmail draft ID using the EXACT approved recipients, subject and body. This replaces any draft edits with that approved MIME content in the drafts.send request. Requires Gmail compose scope, EMAIL_SEND_ENABLED, recipient allowlists, confirm_send after approval and stable key. Never retries; a new key cannot bypass this draft reservation.',
    inputSchema: sendDraftSchema, annotations: {readOnlyHint:false,destructiveHint:true,idempotentHint:true,openWorldHint:true},
  }, async args => mcpResult(await app.call('gmail_send_draft', args)));
  server.registerTool('gmail_get_operation_status', {
    description: 'Read account-scoped durable status for a draft-create or saved-draft-send key. Returns states and confirmed references, not email content. not_found is not proof of failure, and uncertain requires reconciliation. Does not search Gmail or prove receipt.',
    inputSchema: operationStatusSchema, annotations: {readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false},
  }, async args => mcpResult(await app.call('gmail_get_operation_status', args)));
  return server;
}
