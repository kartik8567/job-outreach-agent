// Stage 6: read-only Gmail sync. Detects when Kartik sent a draft and when the company replied,
// suppresses domains that say no, and prepares ONE polite follow-up draft after N days of silence.
import { query } from '../db/pool.js';
import { providers } from '../providers/index.js';
import { emailDomain } from '../lib/domain.js';
import { getSettings, setStage, logEvent, suppress, isSuppressed } from '../lib/store.js';
import { writeFollowup } from './writer.js';
import { createGmailDraft } from './drafts.js';
import { isBounce, pauseSending } from './send.js';
import { syncReplies, draftNewReplies } from './replies.js';

// A bounce for one of our emails: never write to that address again, and pause all sending until Kartik
// looks at it and resumes in Settings.
async function handleBounce(e, m, stats) {
  const { rowCount } = await query(
    `UPDATE emails SET send_state='bounced', bounced_at=$2, updated_at=now() WHERE id=$1 AND bounced_at IS NULL`, [e.id, m.date || new Date()]);
  if (!rowCount) return;
  stats.bounced = (stats.bounced || 0) + 1;
  await logEvent(e.company_id, 'bounced', { email_id: e.id, to: e.to_email, subject: m.subject || null });
  await suppress(e.to_email, `Bounced: ${String(m.subject || 'delivery failure').slice(0, 80)}`);
  await pauseSending(`An email to ${e.to_email} bounced`, { email_id: e.id, company_id: e.company_id });
}

const NO_RE = /\b(not interested|no (current )?openings?|no (open )?(vacancies|positions|roles)|not hiring|aren'?t hiring|are not hiring|unsubscribe|stop (emailing|contacting|sending|writing)|remove me|take me off|do not (contact|email)|don'?t (contact|email))\b/i;

// The new part of a reply: drop quoted lines and everything from "On ... wrote:" down.
export function unquoted(text) {
  const out = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    if (/^On .{5,200}wrote:\s*$/i.test(line.trim()) || /^-{2,}\s*Original Message/i.test(line.trim())) break;
    if (/^\s*>/.test(line)) continue;
    out.push(line);
  }
  return out.join('\n').trim();
}

// An explicit request to stop: the domain goes on the do-not-contact list at once, even before the reply is sorted.
// A plain "no" (no openings, not interested) does not: Kartik can still send a short thank-you.
const STOP_RE = /\b(unsubscribe|stop (emailing|contacting|sending|writing)|remove me|take me off|do not (contact|email)|don'?t (contact|email))\b/i;
export function isStopRequest(text) {
  const t = unquoted(text);
  if (STOP_RE.test(t)) return true;
  const words = t.split(/\s+/).filter(Boolean);
  return words.length <= 12 && /\bstop\b/i.test(t);
}

export function isNegativeReply(text) {
  const t = unquoted(text);
  if (NO_RE.test(t)) return true;
  const words = t.split(/\s+/).filter(Boolean);
  return words.length <= 12 && /\bstop\b/i.test(t);
}

const hasLabel = (m, l) => (m.labels || []).includes(l);

export async function syncGmail({ now = new Date(), draftReplies = true } = {}) {
  const { gmail } = await providers();
  const status = await gmail.status();
  if (!status.connected) return { skipped: 'gmail not connected' };
  const stats = { checked: 0, sent: 0, replied: 0, suppressed: 0, draftsRemoved: 0, bounced: 0 };
  await reconcileStuckSends(gmail, stats);
  const { rows } = await query(
    `SELECT e.*, c.domain, c.stage AS company_stage FROM emails e JOIN companies c ON c.id=e.company_id
     WHERE e.status IN ('drafted','sent') AND e.gmail_thread_id IS NOT NULL ORDER BY e.id`,
  );
  for (const e of rows) {
    stats.checked++;
    const thread = await gmail.getThread(e.gmail_thread_id);
    const mine = (m) => hasLabel(m, 'SENT') && !hasLabel(m, 'DRAFT');
    if (e.status === 'drafted') {
      // The initial email is the first sent message; a follow-up is any sent message after the initial one.
      const sentMsgs = (thread || []).filter(mine);
      const sent = e.kind === 'initial' ? sentMsgs[0] : sentMsgs.find((m) => m.date > (e.drafted_at || 0)) || (sentMsgs.length > 1 ? sentMsgs.at(-1) : null);
      if (sent) {
        await query(
          `UPDATE emails SET status='sent', sent_at=$2, gmail_message_id=$3, rfc_message_id=COALESCE($4, rfc_message_id),
             sent_via=COALESCE(sent_via, CASE WHEN send_state='sending' THEN 'app' ELSE 'gmail' END),
             send_state=CASE WHEN send_state='sending' THEN 'sent' ELSE NULL END,
             send_requested_at=CASE WHEN send_state='sending' THEN send_requested_at ELSE NULL END,
             send_scheduled_at=NULL, updated_at=now() WHERE id=$1`,
          [e.id, sent.date, sent.id, sent.rfcMessageId],
        );
        if (e.kind === 'initial' && ['drafted', 'email_ready'].includes(e.company_stage)) await setStage(e.company_id, 'sent', { sent_at: sent.date });
        else await logEvent(e.company_id, `${e.kind}_sent`, { sent_at: sent.date });
        e.status = 'sent';
        e.sent_at = sent.date;
        stats.sent++;
      } else if (!(await gmail.draftExists(e.gmail_draft_id))) {
        // Kartik deleted the draft without sending: back to "Email ready".
        await query(`UPDATE emails SET status='ready', gmail_draft_id=NULL, gmail_message_id=NULL, gmail_thread_id=NULL, drafted_at=NULL, updated_at=now() WHERE id=$1`, [e.id]);
        if (e.kind === 'initial') await setStage(e.company_id, 'email_ready', { reason: 'Gmail draft was deleted' });
        stats.draftsRemoved++;
        continue;
      }
    }
    if (e.status !== 'sent' || !thread) continue;
    const bounce = thread.find((m) => isBounce(m) && new Date(m.date) >= new Date(e.sent_at));
    if (bounce) { await handleBounce(e, bounce, stats); continue; }
    const theirDomains = new Set([e.domain, emailDomain(e.to_email)].filter(Boolean));
    const reply = thread.find((m) => !hasLabel(m, 'SENT') && !hasLabel(m, 'DRAFT') && new Date(m.date) >= new Date(e.sent_at)
      && theirDomains.has(emailDomain(String(m.from || '').match(/[^<\s]+@[^>\s]+/)?.[0])));
    if (!reply) continue;
    const text = reply.text || reply.snippet || '';
    await query(`UPDATE emails SET status='replied', replied_at=$2, reply_snippet=$3, updated_at=now() WHERE company_id=$1 AND status IN ('sent','drafted')`,
      [e.company_id, reply.date, unquoted(text).slice(0, 500)]);
    stats.replied++;
    if (!['interview', 'rejected'].includes(e.company_stage)) await setStage(e.company_id, 'replied', { from: reply.from });
    if (isStopRequest(text)) {
      await suppress(e.domain, `Reply asked to stop: "${unquoted(text).slice(0, 120)}"`);
      stats.suppressed++;
    }
  }
  await findInboxBounces(gmail, stats);
  // Every reply stored in full; the newest unanswered one in each conversation gets a draft for Kartik to review.
  await syncReplies(gmail, stats, { me: status.email });
  if (draftReplies) stats.replyDrafts = (await draftNewReplies()).drafted;
  return stats;
}

// Bounces that Gmail did not put in the original thread: look for mail-system messages naming an address we
// sent to in the last two weeks. Read-only.
async function findInboxBounces(gmail, stats) {
  const { rows: sent } = await query(
    `SELECT e.*, c.domain FROM emails e JOIN companies c ON c.id=e.company_id
     WHERE e.sent_at > now() - interval '14 days' AND e.bounced_at IS NULL AND e.to_email IS NOT NULL`);
  if (!sent.length) return;
  let ids = [];
  try { ids = await gmail.searchMessages('from:(mailer-daemon OR postmaster) newer_than:14d', 20); } catch { return; }
  for (const id of ids) {
    const m = await gmail.getMessage(id).catch(() => null);
    if (!m || !isBounce(m)) continue;
    const text = `${m.subject || ''}\n${m.text || ''}`.toLowerCase();
    const e = sent.find((x) => text.includes(x.to_email.toLowerCase()) && new Date(m.date) >= new Date(x.sent_at));
    if (e) await handleBounce(e, m, stats);
  }
}

// A send that never finished (the process stopped mid-way): Gmail is the record of whether it went out.
async function reconcileStuckSends(gmail, stats) {
  const { rows } = await query(
    `SELECT e.*, c.stage AS company_stage FROM emails e JOIN companies c ON c.id=e.company_id
     WHERE e.send_state='sending' AND e.send_started_at < now() - interval '10 minutes'`);
  for (const e of rows) {
    const found = e.send_rfc_message_id ? await gmail.searchMessages(`in:sent rfc822msgid:${e.send_rfc_message_id}`, 1).catch(() => []) : [];
    if (found.length) {
      const m = await gmail.getMessage(found[0]).catch(() => null);
      await query(
        `UPDATE emails SET status='sent', send_state='sent', sent_via='app', sent_at=COALESCE($2, now()), gmail_message_id=$3,
           gmail_thread_id=COALESCE($4, gmail_thread_id), gmail_draft_id=NULL, updated_at=now() WHERE id=$1`,
        [e.id, m?.date || null, found[0], m?.threadId || null]);
      if (e.kind === 'initial' && ['email_ready', 'drafted'].includes(e.company_stage)) await setStage(e.company_id, 'sent', { via: 'dashboard', recovered: true });
      stats.sent++;
    } else {
      await query(`UPDATE emails SET send_state='failed', send_error='The send did not finish and nothing is in Gmail Sent. Press Send to try again.', updated_at=now() WHERE id=$1`, [e.id]);
    }
  }
}

// After N days with no reply, write one short follow-up as a draft in the same thread.
export async function prepareFollowups({ now = new Date() } = {}) {
  const { gmail } = await providers();
  if (!(await gmail.status()).connected) return { skipped: 'gmail not connected' };
  const settings = await getSettings();
  const cutoff = new Date(now.getTime() - settings.followupDays * 86400_000);
  const { rows } = await query(
    `SELECT e.* , c.domain FROM emails e JOIN companies c ON c.id=e.company_id
     WHERE e.kind='initial' AND e.status='sent' AND e.sent_at <= $1 AND c.stage='sent'
       AND NOT EXISTS (SELECT 1 FROM emails f WHERE f.company_id=e.company_id AND f.kind='followup')`,
    [cutoff],
  );
  let prepared = 0;
  for (const e of rows) {
    if (await isSuppressed(e.domain)) continue;
    const f = await writeFollowup(e);
    const { rows: [row] } = await query(
      `INSERT INTO emails(company_id, kind, parent_id, to_email, subject, body, model, rules, needs_review)
       VALUES ($1,'followup',$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (company_id, kind) WHERE kind IN ('initial','followup') DO NOTHING RETURNING id`,
      [e.company_id, e.id, e.to_email, f.subject, f.body, f.model, f.rules, !f.rules.passed],
    );
    if (!row) continue;
    await createGmailDraft(row.id);
    prepared++;
  }
  return { prepared };
}

