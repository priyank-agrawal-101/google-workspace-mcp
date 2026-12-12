import type { Config } from '../config.js';
import { AppError } from '../errors.js';
import type { AppendInput } from '../schemas/docs.js';

export function normalizeDocumentId(value: string): string {
  if (/^[A-Za-z0-9_-]+$/.test(value)) return value;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.hostname !== 'docs.google.com' || url.port || url.username || url.password) throw new Error();
    const match = /^\/document\/(?:u\/\d+\/)?d\/([A-Za-z0-9_-]+)(?:\/|$)/.exec(url.pathname);
    if (match?.[1]) return match[1];
  } catch { /* Return a safe validation error, never the input URL. */ }
  throw new AppError('INVALID_ARGUMENT', 'Provide a Google Docs document ID or a standard HTTPS docs.google.com document URL.');
}

export function prepareAppend(input: AppendInput, config: Config) {
  if (!input.text.trim()) throw new AppError('INVALID_ARGUMENT', 'Append text cannot be empty or whitespace-only.');
  const insertedText = ({ none: '', newline: '\n', blank_line: '\n\n' }[input.separator]) + input.text;
  const characters = Array.from(insertedText).length;
  if (characters > config.maxAppendCharacters) throw new AppError('INVALID_ARGUMENT', 'Append exceeds the configured Unicode character limit, including separator.');
  return { document_id: normalizeDocumentId(input.document_id), text: insertedText, tab_id: input.tab_id,
    characters_added: characters };
}

export const documentUrl = (id: string) => `https://docs.google.com/document/d/${id}/edit`;
