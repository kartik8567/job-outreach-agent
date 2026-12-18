// Builds an RFC 5322 message (plain text + optional PDF attachment). Used for Gmail drafts, sends and .eml export.
// Deliberately plain: one recipient, no CC/BCC, no HTML part, no tracking, no List-Unsubscribe or bulk-mail headers.
import crypto from 'node:crypto';

const wrap76 = (b64) => b64.replace(/.{1,76}/g, '$&\r\n').trimEnd();

// RFC 2047 encoded-word for non-ASCII headers (subjects may contain an en dash).
export function encodeHeader(value) {
  const v = String(value ?? '').replace(/[\r\n]+/g, ' ');
  return /^[\x20-\x7e]*$/.test(v) ? v : `=?UTF-8?B?${Buffer.from(v, 'utf8').toString('base64')}?=`;
}

function address(name, email) {
  if (!name) return email;
  const n = /^[\x20-\x7e]*$/.test(name) ? `"${name.replace(/["\\]/g, '')}"` : encodeHeader(name);
  return `${n} <${email}>`;
}

export function newMessageId(domain = 'outreach.local') {
  return `<${crypto.randomUUID()}@${domain}>`;
}

/**
 * buildMime({ fromName, fromEmail, to, subject, body, attachment?: {filename, content: Buffer, contentType},
 *             messageId?, inReplyTo?, references?, unsent? })
 */
export function buildMime(m) {
  const headers = [
    `From: ${address(m.fromName, m.fromEmail)}`,
    `To: ${m.to}`,
    `Subject: ${encodeHeader(m.subject)}`,
    `Date: ${new Date().toUTCString().replace('GMT', '+0000')}`,
    `Message-ID: ${m.messageId || newMessageId(String(m.fromEmail).split('@')[1])}`,
    'MIME-Version: 1.0',
  ];
  if (m.inReplyTo) headers.push(`In-Reply-To: ${m.inReplyTo}`, `References: ${m.references || m.inReplyTo}`);
  if (m.unsent) headers.push('X-Unsent: 1'); // Outlook/Thunderbird open the .eml as an editable draft

  const textPart = [
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
    '',
    wrap76(Buffer.from(String(m.body).replace(/\r?\n/g, '\r\n'), 'utf8').toString('base64')),
  ].join('\r\n');

  if (!m.attachment) {
    return [...headers, textPart].join('\r\n') + '\r\n';
  }
  const boundary = `=_outreach_${crypto.randomBytes(12).toString('hex')}`;
  const a = m.attachment;
  return [
    ...headers,
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    textPart,
    `--${boundary}`,
    `Content-Type: ${a.contentType || 'application/pdf'}; name="${a.filename}"`,
    `Content-Disposition: attachment; filename="${a.filename}"`,
    'Content-Transfer-Encoding: base64',
    '',
    wrap76(a.content.toString('base64')),
    `--${boundary}--`,
    '',
  ].join('\r\n');
}

export const toBase64Url = (s) => Buffer.from(s, 'utf8').toString('base64url');
