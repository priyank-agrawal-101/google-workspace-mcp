import { google, type docs_v1 } from 'googleapis';
import type { Config } from '../config.js';
import type { AuthSession } from '../auth/oauth.js';
import { AppError } from '../errors.js';
import { documentUrl } from '../preparation/document.js';
import { googleError, safeRead } from './errors.js';

export interface DocumentInfo { document_id: string; document_title: string; document_url: string;
  tabs: { tab_id: string; title: string; index?: number }[]; revision_id?: string }
export interface DocumentContent extends DocumentInfo {
  tab_id?: string; text: string; end_index: number; replaceable: boolean;
}
export interface WorkspaceApi {
  createDocument(session: AuthSession, title: string): Promise<Record<string, unknown>>;
  readDocument(session: AuthSession, id: string, tabId?: string): Promise<DocumentContent>;
  replaceText(session: AuthSession, info: DocumentContent, text: string, revision: string): Promise<Record<string, unknown>>;
  getDocument(session: AuthSession, id: string, tabId?: string): Promise<DocumentInfo>;
  sendDraft(session: AuthSession, draftId: string, raw: string): Promise<Record<string, unknown>>;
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

export function mapContent(data: docs_v1.Schema$Document, id: string, limit: number, tabId?: string): DocumentContent {
  const info = mapDocument(data, id, tabId);
  const tabs: docs_v1.Schema$Tab[] = [];
  const walk = (items: docs_v1.Schema$Tab[]) => { for (const item of items) { tabs.push(item); walk(item.childTabs ?? []); } };
  walk(data.tabs ?? []);
  if (!tabId && tabs.length > 1) throw new AppError('INVALID_ARGUMENT', 'Select an explicit tab for a multi-tab document.');
  const tab = tabId ? tabs.find(item => item.tabProperties?.tabId === tabId) : tabs[0];
  const body = tab ? tab.documentTab?.body : data.body;
  if (!body?.content?.length) throw new AppError('INVALID_ARGUMENT', 'Document body is unavailable.');
  let replaceable = true;
  let text = '';
  for (const item of body.content) {
    if (item.sectionBreak && (item.startIndex ?? 0) === 0 && item.endIndex === 1) continue;
    if (!item.paragraph) { replaceable = false; continue; }
    for (const element of item.paragraph.elements ?? []) {
      if (element.textRun?.content === undefined) { replaceable = false; continue; }
      text += element.textRun.content;
      if (text.length > limit * 2) throw new AppError('INVALID_ARGUMENT', 'Document body exceeds the configured read limit.');
    }
  }
  if (Array.from(text).length > limit) throw new AppError('INVALID_ARGUMENT', 'Document body exceeds the configured read limit.');
  const end = body.content.at(-1)?.endIndex;
  if (!end || end < 2) throw new AppError('INVALID_ARGUMENT', 'Document body range is unavailable.');
  // Preserve the mandatory final newline. Replacement only supports plain paragraph bodies.
  return { ...info, ...(tab?.tabProperties?.tabId ? { tab_id: tab.tabProperties.tabId } : {}),
    text, end_index: end - 1, replaceable };
}

export function replaceRequest(info: DocumentContent, text: string, revision: string): docs_v1.Schema$BatchUpdateDocumentRequest {
  const tab = info.tab_id ? { tabId: info.tab_id } : {};
  return { writeControl: { requiredRevisionId: revision }, requests: [
    ...(info.end_index > 1 ? [{ deleteContentRange: { range: { startIndex: 1, endIndex: info.end_index, ...tab } } }] : []),
    { insertText: { text, location: { index: 1, ...tab } } },
  ] };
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
  async createDocument(session: AuthSession, title: string) {
    try {
      const { data } = await this.docs.documents.create({ requestBody: { title }, fields: 'documentId,title' }, this.options(session));
      if (!data.documentId || !/^[A-Za-z0-9_-]+$/.test(data.documentId)) throw new AppError('OUTCOME_UNKNOWN', 'Google did not return a valid document ID. Inspect Drive before retrying.');
      return { status: 'created', document_id: data.documentId, document_title: data.title ?? title,
        document_url: documentUrl(data.documentId), content_written: false };
    } catch (e) { throw googleError(e, true); }
  }
  async readDocument(session: AuthSession, id: string, tabId?: string): Promise<DocumentContent> {
    const data = await safeRead(async remaining => (await this.docs.documents.get({ documentId: id,
      includeTabsContent: true, fields: 'documentId,title,revisionId,body,tabs' }, this.options(session, remaining))).data, this.config.requestTimeoutMs);
    return mapContent(data, id, this.config.maxAppendCharacters, tabId);
  }
  async replaceText(session: AuthSession, info: DocumentContent, text: string, revision: string) {
    try {
      await this.docs.documents.batchUpdate({ documentId: info.document_id,
        requestBody: replaceRequest(info, text, revision) }, this.options(session));
      return { status: 'replaced', document_id: info.document_id, document_url: info.document_url,
        ...(info.tab_id ? { tab_id: info.tab_id } : {}), characters_written: Array.from(text).length,
        body_verified: false, layout_verified: false, recipient_access_verified: false };
    } catch (e) { throw googleError(e, true); }
  }
  async createDraft(session: AuthSession, raw: string) {
    try {
      const { data } = await this.gmail.users.drafts.create({ userId: 'me', requestBody: { message: { raw } } }, this.options(session));
      if (!data.id) throw new AppError('OUTCOME_UNKNOWN', 'Gmail did not return a draft ID. Inspect Drafts before retrying.');
      return { status: 'draft_created', draft_id: data.id, ...(data.message?.id ? { message_id: data.message.id } : {}), message: 'Gmail draft created; email was not sent.' };
    } catch (e) { throw googleError(e, true); }
  }
  async sendDraft(session: AuthSession, draftId: string, raw: string) {
    try {
      const { data } = await this.gmail.users.drafts.send({ userId: 'me', requestBody: { id: draftId, message: { raw } } }, this.options(session));
      if (!data.id || !/^[A-Za-z0-9_-]+$/.test(data.id)) throw new AppError('OUTCOME_UNKNOWN', 'Gmail did not return a valid sent message ID. Check the operation status before further action.');
      return { status: 'sent', draft_id: draftId, message_id: data.id,
        ...(data.threadId ? { thread_id: data.threadId } : {}), sent_saved_draft: true };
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
