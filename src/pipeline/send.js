// Sending one email from Kartik's Gmail. It only ever happens because he pressed Send on the dashboard:
// requestSend (called by the authenticated POST /api/emails/:id/send) is the only code that sets
// send_requested_at, and performSend refuses any row without it. The worker runs performSend only for emails
// he already queued, so nothing is ever sent on its own.
//
// Safety: one conditional UPDATE per state change (queued -> sending -> sent) under the row lock, so a double
// click, a retry or two processes can never send the same email twice. A daily cap (25 by default; optional warm-up),
// a 4-minute gap between sends, and an automatic pause when a bounce shows up in the inbox.
import { query, tx } from '../db/pool.js';
import { config } from '../config.js';
import { rulesNow, isProtected, fixPlan } from './autofix.js';
import { providers } from '../providers/index.js';
import { getSettings, isSuppressed, setStage, logEvent } from '../lib/store.js';
import { newMessageId } from '../lib/mime.js';
import { attachmentFor } from '../resume/service.js';
import { enqueue } from '../jobs/queue.js';
import { linksIn, MAX_LINKS, fillIns } from './rules.js';
import { findContacted, contactedReason } from './contacted.js';

export class SendBlockedError extends Error {
  constructor(message, code) {
    super(message);
    this.status = 409;
    this.code = code;
  }
}

const ADDRESS = /^[^@\s,;<>]+@[^@\s,;<>]+\.[a-z]{2,}$/i;
const GAP_MS = () => config.send.gapMinutes * 60_000;

// Warm-up step for the week since the first real send (no send yet: week 1).
export function warmupCap(firstSentAt, now = new Date(), steps = config.send.warmup) {
  if (!firstSentAt) return { week: 1, cap: steps[0] };
  const days = Math.max(0, Math.floor((now.getTime() - new Date(firstSentAt).getTime()) / 86400_000));
  const week = Math.min(steps.length, Math.floor(days / 7) + 1);
  return { week, cap: steps[week - 1] };
}

// The day's cap: Kartik's number, or the default (25). With the optional warm-up turned on, the warm-up step
// for the current week also applies until the schedule is over.
export function effectiveCap(warm, ownerCap, { warmup = false, steps = config.send.warmup } = {}) {
  const cap = ownerCap ?? config.send.defaultCap;
  if (!warmup) return cap;
  if (cap <= warm.cap) return cap;
  return warm.week >= steps.length ? cap : warm.cap;
}

// Today's numbers for the Today page, Settings and the Send button. `db` lets the caller read inside its transaction.
export async function sendStatus({ now = new Date(), db = { query } } = {}) {
  const settings = await getSettings();
  const { rows: [r] } = await db.query(
    `SELECT
       (SELECT MIN(sent_at) FROM emails WHERE sent_at IS NOT NULL) AS first_sent,
       (SELECT COUNT(*)::int FROM emails WHERE sent_at IS NOT NULL
          AND (sent_at AT TIME ZONE $1)::date = ($2::timestamptz AT TIME ZONE $1)::date) AS sent_today,
       (SELECT COUNT(*)::int FROM emails WHERE send_state IN ('queued', 'sending')) AS queued,
       (SELECT MAX(t) FROM (
          SELECT MAX(send_started_at) AS t FROM emails
          UNION ALL SELECT MAX(send_scheduled_at) FROM emails WHERE send_state = 'queued'
          UNION ALL SELECT MAX(sent_at) FROM emails WHERE sent_via = 'app') x) AS last_slot`,
    [config.tz, now],
  );
  const warm = warmupCap(r.first_sent, now);
  const ownerCap = settings.sendCapPerDay ?? null;
  const warmupOn = !!settings.sendWarmup;
  const cap = effectiveCap(warm, ownerCap, { warmup: warmupOn });
  const nextSlot = r.last_slot ? new Date(Math.max(now.getTime(), new Date(r.last_slot).getTime() + GAP_MS())) : now;
  return {
    cap, week: warm.week, warmupCap: warm.cap, ownerCap, warmup: warmupOn, warmupSteps: config.send.warmup, defaultCap: config.send.defaultCap, hardMax: config.send.hardMaxFromDashboard,
    firstSentAt: r.first_sent, sentToday: r.sent_today, queued: r.queued, left: Math.max(0, cap - r.sent_today - r.queued),
    gapMinutes: config.send.gapMinutes, nextSlotAt: nextSlot, paused: settings.sendPaused || null,
  };
}

async function loadEmail(emailId, db = { query }) {
  const { rows: [e] } = await db.query(
    `SELECT e.*, c.domain, c.name AS company_name, c.stage AS company_stage FROM emails e JOIN companies c ON c.id = e.company_id WHERE e.id = $1`,
    [emailId]);
  if (!e) throw Object.assign(new Error('Email not found'), { status: 404 });
  return e;
}

// Plain-text rules a sent message must meet (the MIME builder adds no HTML, tracking or bulk-mail headers).
export function deliverabilityIssues(e) {
  const out = [];
  if (!e.to_email || !ADDRESS.test(e.to_email.trim())) out.push('Exactly one valid recipient is needed');
  const links = linksIn(e.body);
  if (links.length > MAX_LINKS) out.push(`The email has ${links.length} links; at most ${MAX_LINKS} (your GitHub)`);
  if (/<\s*(html|body|img|a\s)/i.test(e.body)) out.push('The body must be plain text');
  return out;
}

/**
 * Why this email cannot be sent right now, in plain words, or null. Shared by the button (disabled reason),
 * the POST route and the worker (which re-checks just before sending).
 * skipCap: the worker does not count the cap again (it was counted when Kartik pressed Send).
 */
export async function sendBlocker(e, { status = null, skipCap = false, db = { query } } = {}) {
  if (['sent', 'replied'].includes(e.status) || e.send_state === 'sent') return { code: 'sent', reason: 'Already sent' };
  if (e.send_state === 'bounced') return { code: 'bounced', reason: 'This address bounced' };
  if (!['ready', 'drafted'].includes(e.status)) return { code: 'state', reason: `Cannot send from status ${e.status}` };
  // Never to a company that was skipped (by Kartik or by the company check) or is on the do-not-contact list.
  const stage = e.company_stage ?? (await db.query('SELECT stage FROM companies WHERE id = $1', [e.company_id])).rows[0]?.stage;
  if (['skipped', 'suppressed'].includes(stage)) return { code: 'skipped', reason: 'This company is skipped. Un-skip it first if you still want to email them.' };
  if (e.kind === 'followup') {
    // The one planned follow-up: to the same company and address as the sent first email, in its thread.
    const { rows: [p] } = await db.query('SELECT status, company_id, to_email, kind FROM emails WHERE id = $1', [e.parent_id]);
    if (!p || p.kind !== 'initial' || !['sent', 'replied'].includes(p.status)) return { code: 'parent', reason: 'Send the first email before the follow-up' };
    if (p.status === 'replied') return { code: 'replied', reason: 'They already replied; answer them in Gmail instead' };
    if (Number(p.company_id) !== Number(e.company_id) || String(p.to_email || '').toLowerCase() !== String(e.to_email || '').toLowerCase()) {
      return { code: 'duplicate', reason: `A follow-up goes only to the address of the first email (${p.to_email})` };
    }
  } else if (e.kind === 'reply') {
    // An answer to their message: only to the person who wrote, only for their newest message, never a second first email.
    const { rows: [r] } = await db.query('SELECT state, from_email, company_id FROM replies WHERE id = $1', [e.reply_id]);
    if (!r) return { code: 'state', reason: 'The message this answers is no longer there' };
    if (r.state === 'superseded') return { code: 'replied', reason: 'They wrote again; answer their newest message instead' };
    if (r.state === 'answered_in_gmail') return { code: 'replied', reason: 'You already answered this in Gmail' };
    if (Number(r.company_id) !== Number(e.company_id) || String(r.from_email).toLowerCase() !== String(e.to_email || '').trim().toLowerCase()) {
      return { code: 'duplicate', reason: `An answer goes only to the person who wrote (${r.from_email})` };
    }
  } else {
    // Never a second first email to a company already emailed (same company, name, domain or address).
    const dup = await findContacted({ emailId: e.id, companyId: e.company_id, toEmail: e.to_email, pending: !skipCap, db });
    if (dup) return { code: 'duplicate', reason: contactedReason(dup), duplicate: dup };
  }
  // Written before the current rules (and not his own edit): one click rewrites it.
  if (e.kind === 'initial' && !isProtected(e)) {
    const { rows: [co] } = await db.query('SELECT track FROM companies WHERE id = $1', [e.company_id]);
    const now = rulesNow(e, co?.track || 'job');
    if (!now.passed) return { code: 'rules', reason: `Doesn't meet the current writing rules: ${now.issues[0].detail}${now.issues.length > 1 ? ` (+${now.issues.length - 1} more)` : ''}`, issues: now.issues.map((i) => i.detail) };
  }
  const blanks = fillIns(e.body);
  if (blanks.length) return { code: 'fill_in', reason: `Fill in ${blanks.map((b) => b.replace(/^\[\s*fill in:?\s*|\]$/gi, '') || 'the blank').join(', ')} first (Edit)` };
  if (e.kind === 'reply' && e.rules && !e.rules.passed) return { code: 'rules', reason: `Doesn't meet the writing rules: ${e.rules.issues?.[0]?.detail || 'see the flags'}`, issues: (e.rules.issues || []).map((i) => i.detail) };
  if (e.needs_review) return { code: 'needs_review', reason: 'Needs your check first: fix what was flagged, or mark it as checked' };
  const dIssues = deliverabilityIssues(e);
  if (dIssues.length) return { code: 'deliverability', reason: dIssues.join('; ') };
  // A reply goes to the address that wrote to him; every other email only to a contact confirmed on a public page.
  const { rows: [contact] } = e.kind === 'reply' ? { rows: [{ source_kind: 'their_reply' }] }
    : await db.query('SELECT source_kind, source_url FROM contacts WHERE company_id = $1 AND lower(email) = lower($2)', [e.company_id, e.to_email]);
  if (!contact) return { code: 'contact', reason: 'The recipient is not a confirmed contact for this company. Set it with Edit contact.' };
  if (contact.source_kind === 'seen_in_search') return { code: 'contact', reason: 'The address was only seen in a search result. Confirm it on a public page first (Edit contact).' };
  if (await isSuppressed(e.domain) || await isSuppressed(e.to_email)) return { code: 'suppressed', reason: 'On the do-not-contact list' };
  const st = status || await sendStatus({ db });
  if (st.paused) return { code: 'paused', reason: 'Sending is paused after a bounce. Resume it in Settings.' };
  if (!skipCap && st.left <= 0) return { code: 'cap', reason: `Today's send limit is reached (${st.cap} a day${st.warmup && st.cap === st.warmupCap ? `, warm-up week ${st.week}` : ''})` };
  return null;
}

// What the review screen shows for each email: can it be sent, why not, or when it will go.
export async function sendView(e, status) {
  if (e.send_state === 'queued') return { can: false, state: 'queued', scheduledAt: e.send_scheduled_at, reason: null };
  if (e.send_state === 'sending') return { can: false, state: 'sending', reason: 'Sending now' };
  const block = await sendBlocker(e, { status });
  const { gmail } = await providers();
  const gmailOn = (await gmail.status()).connected;
  if (!block && !gmailOn) return { can: false, state: e.send_state, code: 'gmail', reason: 'Connect Gmail in Settings to send from the dashboard' };
  const fix = ['rules', 'needs_review'].includes(block?.code) ? await fixPlan(e) : null;
  return { can: !block, state: e.send_state, code: block?.code || null, reason: block?.reason || null, issues: block?.issues || null, error: e.send_error || null, fix };
}

async function markSent(e, { messageId, threadId, rfcMessageId, via }) {
  await query(
    `UPDATE emails SET status = 'sent', send_state = 'sent', sent_at = now(), sent_via = 'app', send_error = NULL,
       gmail_message_id = COALESCE($2, gmail_message_id), gmail_thread_id = COALESCE($3, gmail_thread_id),
       rfc_message_id = COALESCE(rfc_message_id, $4), gmail_draft_id = NULL, updated_at = now()
     WHERE id = $1`,
    [e.id, messageId, threadId, rfcMessageId]);
  await logEvent(e.company_id, 'email_sent', { email_id: e.id, kind: e.kind, to: e.to_email, via, gmail_message_id: messageId });
  if (e.kind === 'initial' && ['email_ready', 'drafted'].includes(e.company_stage)) await setStage(e.company_id, 'sent', { by: 'kartik', via: 'dashboard' });
  else if (e.kind === 'followup') await logEvent(e.company_id, 'followup_sent', { via: 'dashboard' });
  else if (e.kind === 'reply' && e.reply_id) await query(`UPDATE replies SET state = 'sent', state_reason = NULL, updated_at = now() WHERE id = $1`, [e.reply_id]);
}

/**
 * Kartik pressed Send. Sends now when the gap allows, otherwise queues it for the next slot.
 * Returns { sent } | { queued, at } | { already }. Throws SendBlockedError with a plain reason.
 */
export async function requestSend(emailId, { now = new Date() } = {}) {
  const { gmail } = await providers();
  let e = await loadEmail(emailId);
  if (e.send_state === 'queued') return { queued: true, at: e.send_scheduled_at, already: true };
  if (e.send_state === 'sending') return { sending: true, already: true };
  if (['sent', 'replied'].includes(e.status)) return { already: true, sent: true };
  if (!(await gmail.status()).connected) throw new SendBlockedError('Connect Gmail in Settings first', 'gmail');

  // A send that failed with an unclear error may still have gone out: look in Sent before trying again.
  if (e.send_state === 'failed' && e.send_rfc_message_id) {
    const found = await gmail.searchMessages(`in:sent rfc822msgid:${e.send_rfc_message_id}`, 1);
    if (found.length) {
      const msg = await gmail.getMessage(found[0]).catch(() => null);
      await markSent(e, { messageId: found[0], threadId: msg?.threadId || null, rfcMessageId: e.send_rfc_message_id, via: 'found in Sent' });
      return { sent: true, recovered: true };
    }
  }

  const slot = await tx(async (client) => {
    // One request at a time, so the cap and the gap are counted correctly.
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['outreach:send']);
    e = await loadEmail(emailId, client);
    // A second click that waited for the lock: the first one already queued or sent it.
    if (['queued', 'sending', 'sent'].includes(e.send_state) || ['sent', 'replied'].includes(e.status)) return null;
    const st = await sendStatus({ now, db: client });
    const block = await sendBlocker(e, { status: st, db: client });
    if (block) throw new SendBlockedError(block.reason, block.code);
    const at = new Date(st.nextSlotAt);
    const { rowCount } = await client.query(
      `UPDATE emails SET send_state = 'queued', send_requested_at = $2, send_scheduled_at = $3, send_error = NULL, updated_at = now()
       WHERE id = $1 AND status IN ('ready', 'drafted') AND (send_state IS NULL OR send_state = 'failed')`,
      [emailId, now, at]);
    if (!rowCount) return null;
    return at;
  });
  if (!slot) return { already: true };
  await logEvent(e.company_id, 'send_requested', { email_id: emailId, kind: e.kind, to: e.to_email, at: slot });
  if (slot.getTime() <= now.getTime() + 1000) return performSend(emailId, { by: 'dashboard' });
  await enqueue('send_email', { emailId }, { runAt: slot, dedupeKey: `send:${emailId}:${slot.getTime()}`, maxAttempts: 1 });
  return { queued: true, at: slot };
}

/**
 * Sends one email Kartik already asked for (send_requested_at set). Used by the dashboard request and by the
 * worker for queued sends. Anything else is refused by the WHERE clause.
 */
export async function performSend(emailId, { by = 'worker' } = {}) {
  const { gmail } = await providers();
  const before = await loadEmail(emailId);
  const rfc = before.gmail_draft_id && before.status === 'drafted' ? (before.rfc_message_id || null) : newMessageId(String(config.fromEmail).split('@')[1]);
  // Claim it and re-check it in one transaction, under the same lock as Send: two sends to one company (or the
  // same email twice) can never both pass the check.
  const claim = await tx(async (client) => {
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['outreach:send']);
    const { rows: [claimed] } = await client.query(
      `UPDATE emails SET send_state = 'sending', send_started_at = now(), send_rfc_message_id = $2, updated_at = now()
       WHERE id = $1 AND send_state = 'queued' AND send_requested_at IS NOT NULL AND status IN ('ready', 'drafted')
       RETURNING id`,
      [emailId, rfc]);
    if (!claimed) return null;
    const row = await loadEmail(emailId, client);
    // Re-check just before sending: things may have changed since he pressed Send.
    const block = await sendBlocker({ ...row, send_state: null }, { skipCap: true, db: client });
    if (block) {
      const back = block.code === 'paused' ? 'queued' : 'failed';
      await client.query(`UPDATE emails SET send_state = $2, send_error = $3, send_rfc_message_id = NULL, updated_at = now() WHERE id = $1`, [emailId, back, block.reason]);
      return { row, block, back };
    }
    return { row };
  });
  if (!claim) return { skipped: 'not queued by Kartik, or already sent' };
  const e = claim.row;
  if (claim.block) {
    await logEvent(e.company_id, 'send_held', { email_id: emailId, reason: claim.block.reason, code: claim.block.code, by });
    return { held: claim.block.reason, state: claim.back };
  }

  try {
    const status = await gmail.status();
    let out;
    let via;
    if (e.status === 'drafted' && e.gmail_draft_id && await gmail.draftExists(e.gmail_draft_id)) {
      out = await gmail.sendDraft(e.gmail_draft_id);
      via = 'gmail_draft';
    } else {
      let threadId = null;
      let inReplyTo = null;
      let references = null;
      let attach = e.kind === 'initial';
      if (e.kind === 'followup') {
        const { rows: [parent] } = await query('SELECT gmail_thread_id, rfc_message_id FROM emails WHERE id = $1', [e.parent_id]);
        threadId = parent?.gmail_thread_id || null;
        inReplyTo = parent?.rfc_message_id || null;
      } else if (e.kind === 'reply') {
        // Same Gmail conversation, answering their message: In-Reply-To and References point at it.
        const { rows: [r] } = await query('SELECT gmail_thread_id, rfc_message_id, references_header, classification FROM replies WHERE id = $1', [e.reply_id]);
        threadId = r?.gmail_thread_id || e.gmail_thread_id || null;
        inReplyTo = r?.rfc_message_id || null;
        references = [r?.references_header, r?.rfc_message_id].filter(Boolean).join(' ') || null;
        attach = !!r?.classification?.asks?.resume; // the resume only when they asked for it
      }
      out = await gmail.sendMessage({
        to: e.to_email.trim(), subject: e.subject, body: e.body,
        attachment: attach ? await attachmentFor(e.company_id) : null,
        threadId, inReplyTo, references, fromEmail: status.email || config.fromEmail, fromName: config.fromName, messageId: rfc,
      });
      via = 'message';
    }
    await markSent(e, { messageId: out.messageId, threadId: out.threadId, rfcMessageId: out.rfcMessageId || rfc, via });
    return { sent: true, via, messageId: out.messageId };
  } catch (err) {
    await query(`UPDATE emails SET send_state = 'failed', send_error = $2, updated_at = now() WHERE id = $1 AND send_state = 'sending'`, [emailId, String(err.message).slice(0, 500)]);
    await logEvent(e.company_id, 'send_error', { email_id: emailId, error: err.message, by });
    throw Object.assign(new Error(`Gmail did not send it: ${err.message}`), { status: 502 });
  }
}

// Kartik changed his mind before a queued send went out.
export async function cancelSend(emailId) {
  const { rows: [e] } = await query(
    `UPDATE emails SET send_state = NULL, send_requested_at = NULL, send_scheduled_at = NULL, send_error = NULL, updated_at = now()
     WHERE id = $1 AND send_state IN ('queued', 'failed') RETURNING company_id`, [emailId]);
  if (!e) throw Object.assign(new Error('Nothing queued to cancel'), { status: 409 });
  await logEvent(e.company_id, 'send_cancelled', { email_id: emailId });
  return { ok: true };
}

// Kartik confirmed a flagged email after reading it: it may be sent.
export async function markReviewed(emailId) {
  const { rows: [e] } = await query(
    `UPDATE emails SET needs_review = false, checker = COALESCE(checker, '{}'::jsonb) || '{"reviewed_by_user": true}'::jsonb, updated_at = now()
     WHERE id = $1 AND status IN ('ready', 'drafted') AND send_state IS DISTINCT FROM 'sending' RETURNING company_id`, [emailId]);
  if (!e) throw Object.assign(new Error('This email cannot be changed now'), { status: 409 });
  await logEvent(e.company_id, 'review_cleared', { email_id: emailId });
  return { ok: true };
}

// ---- pause / resume (a bounce pauses every send until Kartik resumes in Settings)
export async function pauseSending(reason, detail = {}) {
  const value = { at: new Date().toISOString(), reason, ...detail };
  await query(
    `INSERT INTO settings(key, value) VALUES ('sendPaused', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    [JSON.stringify(value)]);
  await logEvent(detail.company_id || null, 'sending_paused', value);
  return value;
}

export async function resumeSending() {
  await query(`DELETE FROM settings WHERE key = 'sendPaused'`);
  await logEvent(null, 'sending_resumed', {});
  // Sends that were held while paused go out again, one gap apart.
  const { rows } = await query(`SELECT id FROM emails WHERE send_state = 'queued' ORDER BY send_scheduled_at, id`);
  let at = Date.now();
  for (const r of rows) {
    await query('UPDATE emails SET send_scheduled_at = $2 WHERE id = $1', [r.id, new Date(at)]);
    await enqueue('send_email', { emailId: r.id }, { runAt: new Date(at), dedupeKey: `send:${r.id}:${at}`, maxAttempts: 1 });
    at += GAP_MS();
  }
  return { ok: true, requeued: rows.length };
}

// Worker job: a send Kartik queued. Never called for anything else.
export async function runQueuedSend({ emailId }) {
  if (!emailId) return { skipped: 'no email' };
  return performSend(Number(emailId), { by: 'worker' });
}

// ---- bounces: a message from the mail system saying an address we sent to does not exist
const BOUNCE_FROM = /mailer-daemon|postmaster|mail delivery (subsystem|system)/i;
const BOUNCE_SUBJECT = /delivery status notification \(failure\)|undeliver|returned mail|failure notice|delivery (has )?failed|address not found|message not delivered/i;
export function isBounce(m) {
  return BOUNCE_FROM.test(String(m.from || '')) || BOUNCE_SUBJECT.test(String(m.subject || ''));
}
