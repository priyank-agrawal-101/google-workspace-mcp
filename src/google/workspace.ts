import { google, type docs_v1 } from 'googleapis';
import type { Config } from '../config.js';
import type { AuthSession } from '../auth/oauth.js';
import { AppError } from '../errors.js';
import { documentUrl } from '../preparation/document.js';
import { googleError, safeRead } from './errors.js';

export interface DocumentInfo { document_id: string; document_title: string; document_url: string;
  tabs: { tab_id: string; title: string; index?: number }[]; revision_id?: string }
export interface WorkspaceApi {
  getDocument(session: AuthSession, id: string, tabId?: string): Promise<DocumentInfo>;
  createDraft(session: AuthSession, raw: string): Promise<Record<string, unknown>>;
  sendEmail(session: AuthSession, raw: string): Promise<Record<string, unknown>>;
  appendText(session: AuthSession, info: DocumentInfo, text: string, tabId?: string): Promise<Record<string, unknown>>;
}

export function appendRequest(info: DocumentInfo, text: string, tabId?: string): docs_v1.Schema$BatchUpdateDocumentRequest {
  return { requests: [{ insertText: { text, endOfSegmentLocation: tabId ? { tabId } : {} } }],
    ...(info.revision_id ? { writeControl: { requiredRevisionId: info.revision_id } } : {}) };
}
export function mapDocument(data: docs_v1.Schema$Document, id: string, tabId?: string): DocumentInfo {
  const tabs: DocumentInfo['tabs'] = [];
  const walk = (items: docs_v1.Schema$Tab[]) => {
    for (const item of items) {
      const p = item.tabProperties;
      if (p?.tabId) tabs.push({ tab_id: p.tabId, title: p.title ?? '', ...(typeof p.index === 'number' ? { index: p.index } : {}) });
      if (item.childTabs) walk(item.childTabs);
    }
  };
  walk(data.tabs ?? []);
  if (tabId && !tabs.some(x => x.tab_id === tabId)) throw new AppError('INVALID_ARGUMENT', 'The supplied tab_id is not present in the document.');
  return { document_id: data.documentId ?? id, document_title: data.title ?? '', document_url: documentUrl(id), tabs,
    ...(data.revisionId ? { revision_id: data.revisionId } : {}) };
}

export class GoogleWorkspace implements WorkspaceApi {
  private readonly gmail = google.gmail({ version: 'v1' });
  private readonly docs = google.docs({ version: 'v1' });
  constructor(private readonly config: Config) {}
  private options(session: AuthSession, timeout = this.config.requestTimeoutMs) {
    // Explicit bearer header avoids OAuth2Client.request's automatic auth-error replay.
    return { headers: { Authorization: `Bearer ${session.accessToken}` }, timeout, retry: false };
  }
  async getDocument(session: AuthSession, id: string, tabId?: string): Promise<DocumentInfo> {
    // Docs currently allows at most three levels of nested tabs. No body fields requested.
    const fields = 'documentId,title,revisionId,tabs(tabProperties,childTabs(tabProperties,childTabs(tabProperties)))';
    const data = await safeRead(async remaining => (await this.docs.documents.get({ documentId: id,
      includeTabsContent: true, fields }, this.options(session, remaining))).data, this.config.requestTimeoutMs);
    return mapDocument(data, id, tabId);
  }
  async createDraft(session: AuthSession, raw: string) {
    try {
      const { data } = await this.gmail.users.drafts.create({ userId: 'me', requestBody: { message: { raw } } }, this.options(session));
      if (!data.id) throw new AppError('OUTCOME_UNKNOWN', 'Gmail did not return a draft ID. Inspect Drafts before retrying.');
      return { status: 'draft_created', draft_id: data.id, ...(data.message?.id ? { message_id: data.message.id } : {}), message: 'Gmail draft created; email was not sent.' };
    } catch (e) { throw googleError(e, true); }
  }
  async sendEmail(session: AuthSession, raw: string) {
    try {
      const { data } = await this.gmail.users.messages.send({ userId: 'me', requestBody: { raw } }, this.options(session));
      if (!data.id) throw new AppError('OUTCOME_UNKNOWN', 'Gmail did not return a message ID. Inspect Sent mail before retrying.');
      return { status: 'sent', message_id: data.id, ...(data.threadId ? { thread_id: data.threadId } : {}), message: 'Email sent.' };
    } catch (e) { throw googleError(e, true); }
  }
  async appendText(session: AuthSession, info: DocumentInfo, text: string, tabId?: string) {
    try {
      await this.docs.documents.batchUpdate({ documentId: info.document_id, requestBody: appendRequest(info, text, tabId) }, this.options(session));
      return { status: 'appended', document_id: info.document_id, document_title: info.document_title,
        document_url: info.document_url, characters_added: Array.from(text).length, message: 'Text appended; prior content preserved.' };
    } catch (e) { throw googleError(e, true); }
  }
}
