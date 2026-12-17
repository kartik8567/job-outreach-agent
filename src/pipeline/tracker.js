// Stage 6: read-only Gmail sync. Detects when Kartik sent a draft and when the company replied,
// suppresses domains that say no, and prepares ONE polite follow-up draft after N days of silence.
import { query } from '../db/pool.js';
import { providers } from '../providers/index.js';
import { emailDomain } from '../lib/domain.js';
import { getSettings, setStage, logEvent, suppress, isSuppressed } from '../lib/store.js';
import { writeFollowup } from './writer.js';
import { createGmailDraft } from './drafts.js';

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

export function isNegativeReply(text) {
  const t = unquoted(text);
  if (NO_RE.test(t)) return true;
  const words = t.split(/\s+/).filter(Boolean);
  return words.length <= 12 && /\bstop\b/i.test(t);
}

const hasLabel = (m, l) => (m.labels || []).includes(l);

export async function syncGmail({ now = new Date() } = {}) {
  const { gmail } = await providers();
  const status = await gmail.status();
  if (!status.connected) return { skipped: 'gmail not connected' };
  const stats = { checked: 0, sent: 0, replied: 0, suppressed: 0, draftsRemoved: 0 };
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
          `UPDATE emails SET status='sent', sent_at=$2, gmail_message_id=$3, rfc_message_id=COALESCE($4, rfc_message_id), updated_at=now() WHERE id=$1`,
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
    const theirDomains = new Set([e.domain, emailDomain(e.to_email)].filter(Boolean));
    const reply = thread.find((m) => !hasLabel(m, 'SENT') && !hasLabel(m, 'DRAFT') && new Date(m.date) >= new Date(e.sent_at)
      && theirDomains.has(emailDomain(String(m.from || '').match(/[^<\s]+@[^>\s]+/)?.[0])));
    if (!reply) continue;
    const text = reply.text || reply.snippet || '';
    await query(`UPDATE emails SET status='replied', replied_at=$2, reply_snippet=$3, updated_at=now() WHERE company_id=$1 AND status IN ('sent','drafted')`,
      [e.company_id, reply.date, unquoted(text).slice(0, 500)]);
    stats.replied++;
    if (!['interview', 'rejected'].includes(e.company_stage)) await setStage(e.company_id, 'replied', { from: reply.from });
    if (isNegativeReply(text)) {
      await suppress(e.domain, `Reply asked to stop or said no: "${unquoted(text).slice(0, 120)}"`);
      stats.suppressed++;
    }
  }
  return stats;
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
       VALUES ($1,'followup',$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (company_id, kind) DO NOTHING RETURNING id`,
      [e.company_id, e.id, e.to_email, f.subject, f.body, f.model, f.rules, !f.rules.passed],
    );
    if (!row) continue;
    await createGmailDraft(row.id);
    prepared++;
  }
  return { prepared };
}

