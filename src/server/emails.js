// The Emails page and the review queue: every email in one of six tabs, and the ordered list of emails waiting
// for Kartik. Sending stays one click per email (POST /api/emails/:id/send); there is no bulk send.
import { query } from '../db/pool.js';
import { sendBlocker, sendStatus } from '../pipeline/send.js';
import { logEvent } from '../lib/store.js';

export const TABS = ['review', 'ready', 'queued', 'sent', 'fix', 'skipped'];
export const TAB_LABELS = { review: 'To review', ready: 'Ready', queued: 'Queued', sent: 'Sent', fix: 'Needs fix', skipped: 'Skipped' };
// Blockers Kartik has to act on; the cap and the bounce pause only delay a send.
const NEEDS_ACTION = new Set(['rules', 'needs_review', 'contact', 'deliverability', 'suppressed', 'state', 'parent', 'replied', 'bounced']);

// Which tab an email belongs in, with the reason when it needs a fix.
export async function emailTab(e, status) {
  if (['sent', 'replied'].includes(e.status) || ['sent', 'bounced'].includes(e.send_state)) return { tab: 'sent' };
  if (['queued', 'sending'].includes(e.send_state)) return { tab: 'queued' };
  if (['skipped', 'suppressed'].includes(e.stage)) return { tab: 'skipped', reason: e.skip_reason || null };
  if (e.send_state === 'failed') return { tab: 'fix', reason: `Last send failed: ${e.send_error || 'unknown error'}`, code: 'failed' };
  const block = await sendBlocker(e, { status });
  if (block && NEEDS_ACTION.has(block.code)) return { tab: 'fix', reason: block.reason, code: block.code };
  return { tab: e.reviewed_at ? 'ready' : 'review', blocked: block?.reason || null };
}

export async function emailList() {
  const status = await sendStatus();
  const { rows } = await query(
    `SELECT e.id, e.company_id, e.kind, e.to_email, e.subject, e.body, e.status, e.send_state, e.send_error, e.send_scheduled_at,
            e.sent_at, e.replied_at, e.needs_review, e.checker, e.rules, e.reviewed_at, e.stale_gmail_draft, e.gmail_draft_id, e.parent_id,
            e.created_at, e.updated_at, c.name AS company, c.domain, c.stage, c.track, c.icp_score,
            COALESCE(c.icp->>'skip_reason', c.icp->'skip'->>'reason') AS skip_reason
     FROM emails e JOIN companies c ON c.id = e.company_id ORDER BY e.id`);
  const out = [];
  for (const e of rows) {
    const t = await emailTab(e, status);
    out.push({
      id: e.id, company_id: e.company_id, company: e.company, kind: e.kind, to_email: e.to_email, subject: e.subject,
      status: e.status, send_state: e.send_state, send_error: e.send_error, scheduled_at: e.send_scheduled_at, sent_at: e.sent_at,
      replied: e.status === 'replied' || e.stage === 'replied' || !!e.replied_at, stale_gmail_draft: !!e.stale_gmail_draft,
      track: e.track, icp_score: e.icp_score, updated_at: e.updated_at, ...t,
    });
  }
  const counts = Object.fromEntries(TABS.map((k) => [k, out.filter((x) => x.tab === k).length]));
  return { rows: out, counts, status };
}

// The review queue: emails to review first (oldest first), then the ones that need a fix.
export function queueOrder(rows) {
  return [...rows.filter((r) => r.tab === 'review'), ...rows.filter((r) => r.tab === 'fix' && r.kind === 'initial')];
}

export function mountEmailRoutes(app, { wrap, idParam }) {
  app.get('/api/emails', wrap(async (req, res) => {
    const { rows, counts, status } = await emailList();
    const tab = TABS.includes(req.query.tab) ? req.query.tab : null;
    const list = tab ? rows.filter((r) => r.tab === tab) : rows;
    if (tab === 'sent') list.sort((a, b) => new Date(b.sent_at || 0) - new Date(a.sent_at || 0));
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
