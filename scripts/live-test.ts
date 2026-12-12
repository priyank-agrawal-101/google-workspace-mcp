import { randomUUID } from 'node:crypto';
import { Application } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { loadEnvironment } from '../src/environment.js';

loadEnvironment();
if (process.env.RUN_LIVE_TESTS !== 'true') {
  process.stderr.write('Live tests disabled. Set RUN_LIVE_TESTS=true only after reviewing dedicated-account test targets and payloads in docs/live-testing.md.\n');
  process.exitCode = 1;
} else {
  const config = loadConfig();
  const recipient = process.env.LIVE_TEST_RECIPIENT;
  const document = process.env.LIVE_TEST_DOCUMENT_ID;
  if (process.env.LIVE_TEST_ACCOUNT_ACKNOWLEDGED !== 'true' || !recipient || !document || config.dryRun) {
    process.stderr.write('Live tests require acknowledged dedicated account, test recipient/document, and DRY_RUN=false. No Google call was made.\n');
    process.exitCode = 1;
  } else {
    const app = new Application(config);
    const runId = process.env.LIVE_TEST_RUN_ID || randomUUID();
    process.stdout.write(JSON.stringify({ live_test_run_id: runId, message: 'Save this ID and reuse LIVE_TEST_RUN_ID when inspecting/retrying this exact test run.' }) + '\n');
    const email = { to: [recipient], subject: 'MCP learning project test', body: 'This is an explicitly approved test from the Google Workspace MCP learning server.' };
    const text = 'MCP learning project: approved append-only test.';
    try {
      const call = async (name: Parameters<Application['call']>[0], args: unknown) => {
        const result = await app.call(name, args);
        process.stdout.write(JSON.stringify(result) + '\n');
        if (result.status === 'error') throw new Error('Live action failed; stop before the next action.');
      };
      await call('google_auth_status', {});
      await call('google_docs_get_document_info', { document_id: document });
      if (process.env.LIVE_TEST_DRAFT_CONFIRMED === 'true') {
        await call('gmail_create_draft', { ...email, confirm_create_draft: true, idempotency_key: `${runId}:draft` });
      }
      if (process.env.LIVE_TEST_APPEND_CONFIRMED === 'true') {
        await call('google_docs_append_text', { document_id: document, text, confirm_append: true, idempotency_key: `${runId}:append` });
      }
      if (process.env.RUN_LIVE_SEND_TEST === 'true' && process.env.LIVE_TEST_SEND_CONFIRMED === 'true') {
        await call('gmail_send_email', { ...email, confirm_send: true, idempotency_key: `${runId}:send` });
      }
      process.stdout.write('Inspect Gmail/Docs to verify results and preservation of existing document content.\n');
    } catch { process.stderr.write('Live checks stopped. Inspect the preceding safe result before retrying. Reuse LIVE_TEST_RUN_ID to avoid repeating confirmed actions.\n'); process.exitCode = 1; }
    finally { app.close(); }
  }
}
