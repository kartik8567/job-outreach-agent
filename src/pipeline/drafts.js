// Stage 5: put the email into Gmail as a DRAFT with the resume attached. Nothing here sends mail: sending
// happens only in send.js, when Kartik presses Send on the dashboard (or in Gmail himself).
import fs from 'node:fs';
import path from 'node:path';
import { query } from '../db/pool.js';
import { config } from '../config.js';
import { providers } from '../providers/index.js';
import { buildMime } from '../lib/mime.js';
import { isSuppressed, setStage, logEvent } from '../lib/store.js';
import { attachmentFor } from '../resume/service.js';
import { findContacted, contactedReason } from './contacted.js';

export class GmailNotConnectedError extends Error {}

export function loadResume() {
  const p = config.resumePdfPath;
  if (!fs.existsSync(p)) throw new Error(`Resume PDF not found at ${p}. Set RESUME_PDF_PATH.`);
  return { filename: process.env.RESUME_FILENAME || path.basename(p), content: fs.readFileSync(p), contentType: 'application/pdf' };
}

async function loadEmail(emailId) {
  const { rows: [e] } = await query(
    `SELECT e.*, c.domain, c.name AS company_name, c.stage AS company_stage FROM emails e JOIN companies c ON c.id=e.company_id WHERE e.id=$1`,
    [emailId],
  );
  if (!e) throw new Error('Email not found');
  return e;
}

export async function createGmailDraft(emailId) {
  const { gmail } = await providers();
  const e = await loadEmail(emailId);
  if (e.status !== 'ready') throw new Error('This email is already in Gmail');
  if (e.kind === 'reply') throw Object.assign(new Error('Answers to replies are sent from the review screen, not saved as Gmail drafts'), { status: 409 });
  if (e.send_state === 'queued' || e.send_state === 'sending') throw new Error('This email is queued to send from the dashboard');
  if (!e.to_email) throw new Error('No recipient');
  if (await isSuppressed(e.domain) || await isSuppressed(e.to_email)) throw new Error(`${e.domain} is on the suppression list`);
  // No Gmail draft of a second first email to a company already emailed (it could be sent from Gmail by mistake).
  if (e.kind === 'initial') {
    const dup = await findContacted({ emailId: e.id, companyId: e.company_id, name: e.company_name, domain: e.domain, toEmail: e.to_email, pending: true });
    if (dup) throw Object.assign(new Error(contactedReason(dup)), { status: 409, code: 'duplicate' });
  }
  const status = await gmail.status();
  if (!status.connected) throw new GmailNotConnectedError('Gmail is not connected');

  let threadId = null;
  let inReplyTo = null;
  if (e.kind === 'followup') {
    const { rows: [parent] } = await query('SELECT gmail_thread_id, rfc_message_id FROM emails WHERE id=$1', [e.parent_id]);
    threadId = parent?.gmail_thread_id || null;
    inReplyTo = parent?.rfc_message_id || null;
  }
  const out = await gmail.createDraft({
    to: e.to_email, subject: e.subject, body: e.body, attachment: e.kind === 'initial' ? await attachmentFor(e.company_id) : null,
    threadId, inReplyTo, fromEmail: status.email || config.fromEmail, fromName: config.fromName,
  });
  await query(
    `UPDATE emails SET status='drafted', gmail_draft_id=$2, gmail_message_id=$3, gmail_thread_id=$4,
       rfc_message_id=COALESCE(rfc_message_id, $5), drafted_at=now(), updated_at=now() WHERE id=$1`,
    [emailId, out.draftId, out.messageId, out.threadId, e.kind === 'initial' ? out.rfcMessageId : null],
  );
  if (e.kind === 'initial') await setStage(e.company_id, 'drafted', { draft_id: out.draftId, mode: status.mode });
  else await logEvent(e.company_id, 'followup_drafted', { draft_id: out.draftId });
  return out;
}

// Fallback while Gmail is not connected: a .eml file Kartik can open in any mail app (opens as unsent).
export async function exportEml(emailId) {
  const e = await loadEmail(emailId);
  let attachment = null;
  try { attachment = e.kind === 'initial' ? await attachmentFor(e.company_id) : null; } catch { attachment = null; }
  const raw = buildMime({
    fromName: config.fromName, fromEmail: config.fromEmail, to: e.to_email, subject: e.subject, body: e.body,
    attachment, unsent: true,
  });
  await logEvent(e.company_id, 'eml_exported', { email_id: emailId, with_resume: !!attachment, resume: attachment?.filename || null });
  const safe = e.company_name.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase();
  return { filename: `${safe || 'email'}-outreach.eml`, raw };
}

// Worker: create drafts for emails that passed every check (flagged ones wait for Kartik's review).
export async function autoDraftReady({ limit = 20 } = {}) {
  const { gmail } = await providers();
  if (!(await gmail.status()).connected) return { drafted: 0, skipped: 'gmail not connected' };
  const { rows } = await query(
    `SELECT e.id FROM emails e JOIN companies c ON c.id=e.company_id
     WHERE e.kind='initial' AND e.status='ready' AND NOT e.needs_review AND e.send_state IS NULL AND c.stage='email_ready'
     ORDER BY e.created_at LIMIT $1`,
    [limit],
  );
  let drafted = 0;
  for (const r of rows) {
    try { await createGmailDraft(r.id); drafted++; } catch (err) { await logEvent(null, 'draft_error', { email_id: r.id, error: err.message }); }
  }
  return { drafted };
}
