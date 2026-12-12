import { ZodError } from 'zod';
import type { Config } from './config.js';
import { AppError, safeError } from './errors.js';
import { GoogleAuth, type AuthProvider } from './auth/oauth.js';
import { KeyringCredentialStore } from './auth/credential-store.js';
import { GoogleWorkspace, type WorkspaceApi, type DocumentInfo } from './google/workspace.js';
import { googleError } from './google/errors.js';
import { draftSchema, sendSchema } from './schemas/email.js';
import { appendSchema, infoSchema } from './schemas/docs.js';
import { prepareEmail, composeEmail } from './preparation/email.js';
import { prepareAppend, normalizeDocumentId, documentUrl } from './preparation/document.js';
import { checkDocument, checkRecipients, diagnostics, gate, type WriteTool } from './policy/write-policy.js';
import { WriteCoordinator } from './policy/write-coordinator.js';
import { Operations } from './persistence/operations.js';
import { createLogger, type LogEvent } from './logger.js';

export type ToolName = WriteTool | 'google_auth_status' | 'google_docs_get_document_info';
export interface Dependencies { auth?: AuthProvider; api?: WorkspaceApi; operations?: () => Operations; log?: (event: LogEvent) => void }

export class Application {
  private readonly auth: AuthProvider;
  private readonly api: WorkspaceApi;
  private readonly writes: WriteCoordinator;
  private readonly log: (event: LogEvent) => void;
  private ownedOperations?: Operations;
  constructor(private readonly config: Config, deps: Dependencies = {}) {
    this.auth = deps.auth ?? new GoogleAuth(config, new KeyringCredentialStore(config.keyringAccount));
    this.api = deps.api ?? new GoogleWorkspace(config);
    this.log = deps.log ?? createLogger(config.logLevel);
    this.writes = new WriteCoordinator(deps.operations ?? (() => {
      this.ownedOperations ??= new Operations(config.sqlitePath, Date.now, config.requestTimeoutMs * 2 + 60000);
      return this.ownedOperations;
    }), config.maxSendsPerHour);
  }
  close() { if (this.ownedOperations?.db.open) this.ownedOperations.close(); }
  async call(tool: ToolName, input: unknown): Promise<Record<string, unknown>> {
    const start = Date.now();
    try {
      const result = await this.run(tool, input);
      this.log({ tool, category: 'success', duration_ms: Date.now() - start });
      return result;
    } catch (e) {
      const error = e instanceof ZodError ? new AppError('INVALID_ARGUMENT', 'Invalid tool arguments. Check required fields, supported types, and limits.') : safeError(e);
      this.log({ tool, category: error.code, duration_ms: Date.now() - start });
      return { status: 'error', code: error.code, message: error.message, retryable: error.retryable };
    }
  }
  private async run(tool: ToolName, input: unknown): Promise<Record<string, unknown>> {
    if (tool === 'google_auth_status') return this.auth.status();
    if (tool === 'google_docs_get_document_info') {
      const args = infoSchema.parse(input);
      const id = normalizeDocumentId(args.document_id);
      const session = await this.auth.authorize(tool);
      try { return { status: 'ok', ...await this.api.getDocument(session, id, args.tab_id) }; }
      catch (e) { throw googleError(e); }
    }
    if (tool === 'google_docs_append_text') {
      const args = appendSchema.parse(input);
      const prepared = prepareAppend(args, this.config);
      const checks = [() => gate(this.config, tool, args.confirm_append), () => checkDocument(this.config, prepared.document_id)];
      if (this.config.dryRun || args.dry_run) return { status: 'dry_run', document_id: prepared.document_id,
        document_url: documentUrl(prepared.document_id), ...(prepared.tab_id ? { tab_id: prepared.tab_id } : {}),
        preview: prepared.text, characters_added: prepared.characters_added, target_access_checked: false,
        policy_diagnostics: diagnostics(checks), message: 'Preview only. No Google access or write; target accessibility was not checked.' };
      checks.forEach(check => check());
      const session = await this.auth.authorize(tool);
      let info: DocumentInfo;
      return this.writes.execute({ namespace: session.namespace, tool, key: args.idempotency_key,
        payload: { document_id: prepared.document_id, text: prepared.text, tab_id: prepared.tab_id },
        prepare: async () => { try { info = await this.api.getDocument(session, prepared.document_id, prepared.tab_id); }
          catch (e) { throw googleError(e); } },
        write: async () => { try { return await this.api.appendText(session, info, prepared.text, prepared.tab_id); }
          catch (e) { throw googleError(e, true); } },
      });
    }
    const args = (tool === 'gmail_create_draft' ? draftSchema : sendSchema).parse(input);
    const email = prepareEmail(args, this.config);
    // Compose before either path, so preview and live MIME validation agree.
    const raw = await composeEmail(email);
    const confirmation = tool === 'gmail_create_draft' ? ('confirm_create_draft' in args ? args.confirm_create_draft : undefined)
      : ('confirm_send' in args ? args.confirm_send : undefined);
    const checks = [() => gate(this.config, tool, confirmation), () => checkRecipients(this.config, email)];
    if (this.config.dryRun || args.dry_run) return { status: 'dry_run', preview: email,
      target_access_checked: false, policy_diagnostics: diagnostics(checks), message: 'Preview only. No Google access, draft, or delivery; recipient accessibility was not checked.' };
    checks.forEach(check => check());
    const session = await this.auth.authorize(tool);
    return this.writes.execute({ namespace: session.namespace, tool, key: args.idempotency_key, payload: email,
      write: async () => { try { return await (tool === 'gmail_create_draft' ? this.api.createDraft(session, raw) : this.api.sendEmail(session, raw)); }
        catch (e) { throw googleError(e, true); } },
    });
  }
}
