import { describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';

describe('real MCP stdio server', () => {
  it('discovers ten tools, calls offline previews, and returns clean structured errors', async () => {
    const transport = new StdioClientTransport({ command: process.execPath, args: ['--import', 'tsx', resolve('src/index.ts')],
      env: { DRY_RUN: 'true', LOG_LEVEL: 'info', ENV_FILE: resolve('tests/no-such-env-file') }, stderr: 'pipe' });
    let logs = ''; transport.stderr?.on('data', chunk => { logs += String(chunk); });
    const client = new Client({ name: 'integration-test', version: '1.0.0' });
    try {
      await client.connect(transport);
      const listing = await client.listTools();
      expect(listing.tools.map(x => x.name)).toEqual(['google_auth_status', 'gmail_create_draft', 'gmail_send_email', 'google_docs_get_document_info', 'google_docs_append_text', 'google_docs_create_document', 'google_docs_read_document', 'google_docs_replace_text', 'gmail_send_draft', 'gmail_get_operation_status']);
      for (const tool of listing.tools) {
        expect(tool.inputSchema.type).toBe('object'); expect(tool.description).toBeTruthy();
        expect(tool.annotations?.readOnlyHint).toBe(tool.name === 'google_auth_status' || tool.name === 'google_docs_get_document_info' || tool.name === 'google_docs_read_document' || tool.name === 'gmail_get_operation_status');
      }
      const result = await client.callTool({ name: 'gmail_send_email', arguments: { to: ['test@example.com'], subject: 'MCP', body: 'PRIVATE MCP BODY' } });
      expect(result.structuredContent).toMatchObject({ status: 'dry_run', target_access_checked: false });
      const append = await client.callTool({ name: 'google_docs_append_text', arguments: { document_id: 'ID', text: 'PRIVATE DOC TEXT' } });
      expect(append.structuredContent).toMatchObject({ status: 'dry_run', preview: '\n\nPRIVATE DOC TEXT' });
      const invalid = await client.callTool({ name: 'gmail_send_email', arguments: { to: ['bad'], subject: 'Hi', body: 'PRIVATE MCP BODY' } });
      expect(invalid.isError).toBe(true); expect(invalid.structuredContent).toMatchObject({ status: 'error', code: 'INVALID_ARGUMENT' });
    } finally { await client.close(); }
    expect(logs).not.toMatch(/PRIVATE MCP BODY|PRIVATE DOC TEXT/);
  });
  it('exits on parent stdin close and emits no ordinary stdout', async () => {
    const child = spawn(process.execPath, ['--import', 'tsx', resolve('src/index.ts')], { env: { ...process.env, ENV_FILE: resolve('tests/no-such-env-file'), DRY_RUN: 'true' }, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = ''; child.stdout.on('data', x => { stdout += String(x); });
    const exited = once(child, 'exit');
    child.stdin.end();
    const timeout = setTimeout(() => child.kill('SIGKILL'), 10000);
    try { expect((await exited)[0]).toBe(0); expect(stdout).toBe(''); }
    finally { clearTimeout(timeout); }
  });
});
