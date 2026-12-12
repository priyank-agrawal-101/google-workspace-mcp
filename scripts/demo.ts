import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { resolve } from 'node:path';

const transport = new StdioClientTransport({ command: process.execPath, args: [resolve('dist/index.js')],
  env: { ...Object.fromEntries(Object.entries(process.env).filter((x): x is [string, string] => x[1] !== undefined)), DRY_RUN: 'true' }, stderr: 'pipe' });
const client = new Client({ name: 'learning-demo', version: '1.0.0' });
try {
  await client.connect(transport);
  process.stdout.write('Tools: ' + (await client.listTools()).tools.map(x => x.name).join(', ') + '\n');
  for (const name of ['gmail_create_draft', 'gmail_send_email']) {
    process.stdout.write(JSON.stringify(await client.callTool({ name, arguments: { to: ['test@example.com'], subject: 'Our first MCP server', body: 'Hello from an offline preview.', dry_run: true } }), null, 2) + '\n');
  }
  process.stdout.write(JSON.stringify(await client.callTool({ name: 'google_docs_append_text', arguments: { document_id: 'DOCUMENT_ID', text: 'Learning checkpoint', dry_run: true } }), null, 2) + '\n');
} finally { await client.close(); }
