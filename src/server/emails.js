// The Emails page and the review queue: every email in exactly one category, and the ordered list of emails waiting
// for Kartik. Sending stays one click per email (POST /api/emails/:id/send); there is no bulk send.
// The same categories (names and colours) are used on the Emails page, the company page and Today.
import { query } from '../db/pool.js';
import { sendBlocker, sendStatus } from '../pipeline/send.js';
import { getSettings, logEvent } from '../lib/store.js';
import { REPLY_KIND_LABELS, REPLY_STATE_LABELS } from '../pipeline/replies.js';

export const TABS = ['review', 'ready', 'queued', 'sent', 'replied', 'followup', 'fix', 'skipped', 'bounced'];
export const TAB_LABELS = {
  review: 'To review', ready: 'Ready to send', queued: 'Queued', sent: 'Sent', replied: 'Replied', followup: 'Follow-up due',
  fix: 'Needs a small fix', skipped: 'Not a fit', bounced: 'Bounced',
};
// Blockers Kartik has to act on; the cap and the bounce pause only delay a send.
const NEEDS_ACTION = new Set(['rules', 'needs_review', 'contact', 'deliverability', 'suppressed', 'state', 'parent', 'fill_in']);
const daysSince = (d, now = Date.now()) => (d ? Math.floor((now - new Date(d).getTime()) / 86400_000) : null);

/**
 * The one category an email is in, with the reason where it helps. e carries the email row plus: stage (company),
 * skip_reason, company_replied, followup_id / followup_state (the company's follow-up row), parent_status.
 */
export async function emailTab(e, status, { followupDays = 6, now = Date.now() } = {}) {
  const sent = ['sent', 'replied'].includes(e.status) || e.send_state === 'sent' || !!e.sent_at;
  if (e.send_state === 'bounced' || e.bounced_at) return { tab: 'bounced', reason: 'The address bounced' };
  if (sent) {
    if (e.kind === 'reply') return { tab: 'replied', reason: 'Your answer was sent' };
    if (e.status === 'replied' || e.replied_at || (e.kind === 'initial' && e.company_replied)) return { tab: 'replied' };
    if (e.kind === 'initial' && !e.followup_id && (daysSince(e.sent_at, now) ?? 0) >= followupDays) {
      return { tab: 'followup', reason: `Sent ${daysSince(e.sent_at, now)} days ago, no reply yet` };
    }
    return { tab: 'sent' };
  }
  if (['queued', 'sending'].includes(e.send_state)) return { tab: 'queued' };
  if (e.kind === 'followup') {
    if (e.parent_status === 'replied' || e.company_replied) return { tab: 'skipped', reason: 'They replied to the first email; answer them in Gmail', code: 'replied' };
  }
  if (['skipped', 'suppressed'].includes(e.stage)) return { tab: 'skipped', reason: e.skip_reason || (e.stage === 'suppressed' ? 'On the do-not-contact list' : null) };
  if (e.send_state === 'failed') return { tab: 'fix', reason: `Last send failed: ${e.send_error || 'unknown error'}`, code: 'failed' };
  const block = await sendBlocker(e, { status });
  // Already emailed (this company under another name, domain or address): out of every to-do list.
  if (block?.code === 'duplicate') return { tab: 'skipped', reason: block.reason, code: 'duplicate', duplicate: block.duplicate || null };
  if (block?.code === 'replied') return { tab: 'skipped', reason: block.reason, code: 'replied' };
  if (block && NEEDS_ACTION.has(block.code)) return { tab: 'fix', reason: block.reason, code: block.code };
  if (e.kind === 'followup') return { tab: 'followup', reason: 'Follow-up ready to review and send', blocked: block?.reason || null };
  return { tab: e.reviewed_at ? 'ready' : 'review', blocked: block?.reason || null };
}

export async function emailList() {
  const status = await sendStatus();
  const settings = await getSettings();
  const { rows } = await query(
    `SELECT e.id, e.company_id, e.kind, e.to_email, e.subject, e.body, e.status, e.send_state, e.send_error, e.send_scheduled_at,
            e.sent_at, e.replied_at, e.bounced_at, e.needs_review, e.checker, e.rules, e.reviewed_at, e.stale_gmail_draft, e.gmail_draft_id, e.parent_id,
            e.reply_id, lr.state AS reply_state, lr.kind AS reply_kind, lr.received_at AS reply_at,
            e.created_at, e.updated_at, c.name AS company, c.domain, c.stage, c.track, c.icp_score,
            c.stage IN ('replied', 'interview') AS company_replied,
            COALESCE(c.icp->>'skip_reason', c.icp->'skip'->>'reason',
              (SELECT ev.detail->>'reason' FROM events ev WHERE ev.company_id = c.id AND ev.kind = 'stage' AND ev.detail->>'stage' = 'skipped' ORDER BY ev.id DESC LIMIT 1)) AS skip_reason,
            f.id AS followup_id, p.status AS parent_status
     FROM emails e JOIN companies c ON c.id = e.company_id
     LEFT JOIN emails f ON f.company_id = e.company_id AND f.kind = 'followup' AND e.kind = 'initial'
     LEFT JOIN emails p ON p.id = e.parent_id
     LEFT JOIN LATERAL (SELECT r.state, r.kind, r.received_at FROM replies r WHERE r.email_id = e.id OR r.id = e.reply_id ORDER BY r.received_at DESC, r.id DESC LIMIT 1) lr ON true
     ORDER BY e.id`);
  const out = [];
  for (const e of rows) {
    const t = await emailTab(e, status, { followupDays: settings.followupDays });
    // Their reply and where it stands (Draft ready / Sent / No reply needed ...), on every email of that conversation.
    const reply = e.reply_state ? { state: e.reply_state, label: REPLY_STATE_LABELS[e.reply_state] || e.reply_state, kind: e.reply_kind, kind_label: REPLY_KIND_LABELS[e.reply_kind] || null, at: e.reply_at } : null;
    if (t.tab === 'replied' && reply && e.kind !== 'reply') t.reason = `${reply.kind_label ? `${reply.kind_label}. ` : ''}${reply.label}`;
    out.push({
      id: e.id, company_id: e.company_id, company: e.company, kind: e.kind, to_email: e.to_email, subject: e.subject,
      status: e.status, send_state: e.send_state, send_error: e.send_error, scheduled_at: e.send_scheduled_at, sent_at: e.sent_at,
      replied: e.status === 'replied' || e.company_replied || !!e.replied_at, stale_gmail_draft: e.stale_gmail_draft || null,
      track: e.track, icp_score: e.icp_score, updated_at: e.updated_at, reply_id: e.reply_id, reply, ...t,
    });
  }
  const counts = Object.fromEntries(TABS.map((k) => [k, out.filter((x) => x.tab === k).length]));
  return { rows: out, counts, status };
}

// The review queue: emails to review first (oldest first), then the ones that need a fix.
export function queueOrder(rows) {
  // Answers to their replies first: someone is waiting on them.
  const answers = rows.filter((r) => r.kind === 'reply' && ['review', 'fix'].includes(r.tab));
  return [...answers, ...rows.filter((r) => r.tab === 'review' && r.kind !== 'reply'), ...rows.filter((r) => r.tab === 'fix' && r.kind === 'initial')];
}

export function mountEmailRoutes(app, { wrap, idParam }) {
  app.get('/api/emails', wrap(async (req, res) => {
    const { rows, counts, status } = await emailList();
    const tab = TABS.includes(req.query.tab) ? req.query.tab : null;
    const list = tab ? rows.filter((r) => r.tab === tab) : rows;
    if (['sent', 'replied', 'followup', 'bounced'].includes(tab)) list.sort((a, b) => new Date(b.sent_at || 0) - new Date(a.sent_at || 0));
    if (tab === 'queued') list.sort((a, b) => new Date(a.scheduled_at || 0) - new Date(b.scheduled_at || 0));
    res.json({ rows: list, counts, labels: TAB_LABELS, send: { sentToday: status.sentToday, cap: status.cap, left: status.left, queued: status.queued, paused: status.paused } });
  }));

  app.get('/api/review/queue', wrap(async (_req, res) => {
    const { rows, counts, status } = await emailList();
    const queue = queueOrder(rows).map((r) => ({ id: r.id, company_id: r.company_id, company: r.company, tab: r.tab, reason: r.reason || null }));
    res.json({ queue, counts, send: { sentToday: status.sentToday, cap: status.cap, left: status.left, queued: status.queued, paused: status.paused } });
  }));

  // Live send state for a few emails (the queue and the Emails page poll this while something is queued).
  app.get('/api/emails/state', wrap(async (req, res) => {
    const ids = String(req.query.ids || '').split(',').map(Number).filter((x) => Number.isInteger(x) && x > 0).slice(0, 50);
    if (!ids.length) return res.json({ states: {} });
    const { rows } = await query('SELECT id, status, send_state, send_error, send_scheduled_at, sent_at FROM emails WHERE id = ANY($1::bigint[])', [ids]);
    res.json({ states: Object.fromEntries(rows.map((r) => [r.id, r])) });
  }));

  // "Save & next": Kartik read it and it is ready to send later.
  app.post('/api/emails/:id/ready', wrap(async (req, res) => {
    const id = idParam(req);
    const { rows: [e] } = await query(`UPDATE emails SET reviewed_at = now() WHERE id = $1 AND status IN ('ready', 'drafted') RETURNING company_id`, [id]);
    if (!e) throw Object.assign(new Error('This email cannot be changed now'), { status: 409 });
    await logEvent(e.company_id, 'email_ready', { email_id: id });
    res.json({ ok: true });
  }));
  app.post('/api/emails/:id/unready', wrap(async (req, res) => {
    await query('UPDATE emails SET reviewed_at = NULL WHERE id = $1', [idParam(req)]);
    res.json({ ok: true });
  }));
}
