import MailComposer from 'nodemailer/lib/mail-composer/index.js';
import { encodeWord } from 'nodemailer/lib/mime-funcs/index.js';
import type { Config } from '../config.js';
import { validateAddress } from '../address.js';
import { AppError } from '../errors.js';
import type { EmailInput } from '../schemas/email.js';

export interface PreparedEmail { to: string[]; cc: string[]; bcc: string[]; subject: string; body: string; reply_to?: string }

export { validateAddress } from '../address.js';

export function prepareEmail(input: EmailInput, config: Config): PreparedEmail {
  if (/[\r\n]/.test(input.subject)) throw new AppError('INVALID_ARGUMENT', 'Subject cannot contain CR or LF.');
  if (Buffer.byteLength(input.subject, 'utf8') > config.maxSubjectBytes || Buffer.byteLength(input.body, 'utf8') > config.maxBodyBytes) {
    throw new AppError('INVALID_ARGUMENT', 'Email subject or body exceeds the configured UTF-8 byte limit.');
  }
  const to = input.to.map(validateAddress), cc = (input.cc ?? []).map(validateAddress), bcc = (input.bcc ?? []).map(validateAddress);
  if (to.length + cc.length + bcc.length > config.maxRecipients) throw new AppError('INVALID_ARGUMENT', 'Too many email recipients.');
  return { to, cc, bcc, subject: input.subject, body: input.body,
    ...(input.reply_to ? { reply_to: validateAddress(input.reply_to) } : {}) };
}

export async function composeEmail(email: PreparedEmail): Promise<string> {
  const message = new MailComposer({ to: email.to, cc: email.cc, bcc: email.bcc, replyTo: email.reply_to,
    subject: email.subject, text: email.body, newline: 'windows', disableFileAccess: true, disableUrlAccess: true,
  }).compile();
  // Gmail's raw MIME must retain Bcc so Google can deliver to these recipients.
  message.keepBcc = true;
  // An unbroken long ASCII subject otherwise produces a >998-byte header line.
  if (Buffer.byteLength(email.subject) > 75) {
    message.setHeader('Subject', { value: encodeWord(email.subject, 'Q', 52), prepared: true, foldLines: true });
  }
  return (await message.build()).toString('base64url');
}
