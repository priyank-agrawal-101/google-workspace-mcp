import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { loadEnvironment } from '../src/environment.js';

loadEnvironment();
const client = new Client({ name: 'railway-verification', version: '1.0.0' });
try {
  const url = new URL(process.env.MCP_REMOTE_URL ?? '');
  const token = process.env.MCP_BEARER_TOKEN || process.env.MCP_ACCESS_TOKEN;
  if (url.protocol !== 'https:' || url.pathname !== '/mcp' || url.username || url.password || url.search || url.hash || !token || /[\r\n]/.test(token)) throw new Error();
  const denied = await fetch(url, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
    headers: { 'Content-Type': 'application/json' }, body: '{}' });
  if (denied.status !== 401) throw new Error();
  const transport = new StreamableHTTPClientTransport(url, { requestInit: { headers: { Authorization: `Bearer ${token}` } } });
  await client.connect(transport);
  const expected = ['google_auth_status', 'gmail_create_draft', 'gmail_send_email', 'google_docs_get_document_info', 'google_docs_append_text', 'google_docs_create_document', 'google_docs_read_document', 'google_docs_replace_text', 'gmail_send_draft', 'gmail_get_operation_status'];
  const listing = await client.listTools();
  if (listing.tools.length !== 10 || expected.some(name => !listing.tools.some(tool => tool.name === name))) throw new Error();
  const preview = await client.callTool({ name: 'gmail_send_email', arguments: {
    to: ['test@example.com'], subject: 'Railway offline preview', body: 'No real email is sent by this check.', dry_run: true,
  } });
  if ((preview.structuredContent as Record<string, unknown> | undefined)?.status !== 'dry_run') throw new Error();
  if (process.env.VERIFY_GOOGLE_AUTH === 'true') {
    const status = await client.callTool({ name: 'google_auth_status', arguments: {} });
    if ((status.structuredContent as Record<string, unknown> | undefined)?.connected !== true) throw new Error();
    process.stdout.write('Google connection validated.\n');
  }
  process.stdout.write('Remote unauthorized denial, ten-tool discovery and offline preview checks passed.\n');
} catch {
  process.stderr.write('Remote verification failed. Check the URL, client access token, read scope and service configuration. No writes were requested.\n');
  process.exitCode = 1;
} finally { await client.close(); }
