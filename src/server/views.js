// JSON for the daily-queue home page, the activity log, statuses and the tailored resume.
import { config } from '../config.js';
import { sendStatus } from '../pipeline/send.js';
import { query } from '../db/pool.js';
import { providers } from '../providers/index.js';
import { getSettings, logEvent } from '../lib/store.js';
import { USD_TO_INR, costUsd } from '../lib/pricing.js';
import { displayStatus, timeline, plainError } from '../lib/status.js';
import { enqueue } from '../jobs/queue.js';
import { processCompany } from '../pipeline/run.js';
import { getResumeRow, buildTailoredResume, setUseTailored, resumePreviewHtml, attachmentFor, loadBase } from '../resume/service.js';
import { log } from '../lib/log.js';
import { emailList, queueOrder } from './emails.js';
import { REPLY_KIND_LABELS, REPLY_STATE_LABELS } from '../pipeline/replies.js';

// ---- time helpers (configured zone)
function tzOffsetMs(t, tz) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
    .formatToParts(new Date(t)).map((x) => [x.type, x.value]));
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - t;
}
export function localDate(t = Date.now(), tz = config.tz) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(t));
}
// Next time the daily run will start (today if not run yet and the time has not passed, else tomorrow).
export function nextRunAt({ scheduleTime, tz = config.tz, now = Date.now(), ranToday = false }) {
  const [h, m] = scheduleTime.split(':').map(Number);
  const at = (dateStr) => {
    const [y, mo, d] = dateStr.split('-').map(Number);
    const guess = Date.UTC(y, mo - 1, d, h, m);
    return guess - tzOffsetMs(guess, tz);
  };
  const today = at(localDate(now, tz));
  if (!ranToday && today > now) return new Date(today).toISOString();
  if (!ranToday) return new Date(now).toISOString(); // due now: runs as soon as the worker is up
  return new Date(at(localDate(now + 86400_000, tz))).toISOString();
}

export async function workerStatus() {
  const { rows: [h] } = await query(`SELECT seen_at FROM heartbeats WHERE name='worker'`);
  const alive = !!h && Date.now() - new Date(h.seen_at).getTime() < 90_000;
  return { alive, seenAt: h?.seen_at || null };
}

// Companies with everything the status needs.
export async function companyRows(where = 'TRUE', params = []) {
  const settings = await getSettings();
  const { rows } = await query(
    `SELECT c.id, c.name, c.domain, c.stage, c.careers_url, c.last_error, c.attempts, c.updated_at, c.created_at, c.source,
       c.track, c.score, c.icp_score, (c.icp->>'skipped_by_icp')::boolean AS skipped_by_icp, COALESCE(c.icp->>'skip_reason', c.icp->'skip'->>'reason') AS icp_skip_reason,
       c.funding->>'publisher' AS funding_publisher, c.funding->>'round' AS funding_round, c.funding->>'date' AS funding_date,
       (SELECT title FROM job_posts j WHERE j.company_id=c.id ORDER BY created_at LIMIT 1) AS job_title,
       (SELECT location FROM job_posts j WHERE j.company_id=c.id ORDER BY created_at LIMIT 1) AS job_location,
       k.email AS contact_email, k.source_kind AS contact_kind,
       e.id AS email_id, e.needs_review, e.status AS email_status, e.sent_at, e.replied_at, e.reply_snippet, e.subject,
       (e.checker->>'passed')::boolean AS checker_passed, (e.rules->>'passed')::boolean AS rules_passed,
       f.status AS followup_status, f.id AS followup_id,
       c.icp->'website' AS website_help,
       sk.detail->>'by' AS skip_by, sk.detail->>'reason' AS skip_reason,
       EXISTS (SELECT 1 FROM run_locks l WHERE l.name = 'company:' || c.id AND l.locked_until > now()) AS busy
     FROM companies c
     LEFT JOIN emails e ON e.company_id=c.id AND e.kind='initial'
     LEFT JOIN emails f ON f.company_id=c.id AND f.kind='followup'
     LEFT JOIN contacts k ON k.company_id=c.id AND k.is_primary
     LEFT JOIN LATERAL (SELECT ev.detail FROM events ev WHERE ev.company_id=c.id AND ev.kind='stage' AND ev.detail->>'stage'='skipped' AND c.stage='skipped'
       ORDER BY ev.id DESC LIMIT 1) sk ON TRUE
     WHERE ${where}
     ORDER BY c.updated_at DESC`, params);
  return rows.map((r) => ({ ...r, status: displayStatus(r, { followupDays: settings.followupDays }) }));
}

// How many emails wait in the review queue (to review + needs a fix), and every category's count (the Emails tabs).
async function reviewCounts(list = null) {
  const { rows, counts } = list || await emailList();
  return { queue: queueOrder(rows).length, counts };
}

// What needs Kartik, most urgent first. Email items come from the email categories (emailRows from emailList), so a
// company already emailed never shows up here as "to review" or "ready" again; only as a reply or a follow-up due.
export function needsYou(rows, emailRows = []) {
  const items = [];
  const mail = new Map();
  for (const m of emailRows) if (m.kind === 'initial' || !mail.has(m.company_id) || ['followup', 'fix', 'review', 'ready'].includes(m.tab)) mail.set(m.company_id, m);
  for (const r of rows) {
    const st = r.status;
    const m = mail.get(r.id);
    const base = { companyId: r.id, name: r.name, status: st, jobTitle: r.job_title };
    const review = (id) => ({ label: 'Review', href: id ? `/review#${id}` : `/company/${r.id}` });
    if (st.key === 'replied' || m?.tab === 'replied') items.push({ ...base, priority: 0, kind: 'reply', title: `${r.name} replied`, detail: r.reply_snippet || 'Open Gmail to read the reply.', action: { label: 'Open', href: `/company/${r.id}` } });
    else if (m?.tab === 'fix') items.push({ ...base, priority: 1, kind: 'check', title: `Fix the email to ${r.name}`, detail: m.reason || st.detail, action: review(m.id) });
    else if (m?.tab === 'review') items.push({ ...base, priority: 1, kind: 'check', title: `Review the email to ${r.name}`, detail: r.subject || st.detail, action: review(m.id) });
    else if (m?.tab === 'ready') items.push({ ...base, priority: 2, kind: 'review', title: `Email to ${r.name} is ready to send`, detail: r.subject || st.detail, action: { label: 'Open', href: `/company/${r.id}` } });
    else if (m?.tab === 'followup') items.push({ ...base, priority: 3, kind: 'followup', title: `Follow-up due for ${r.name}`, detail: m.reason || st.detail, action: { label: 'Open', href: `/company/${r.id}` } });
    else if (m) continue;
    else if (st.key === 'check') items.push({ ...base, priority: 1, kind: 'check', title: `Check the email to ${r.name}`, detail: st.detail, action: review(r.email_id) });
    else if (st.key === 'ready') items.push({ ...base, priority: 2, kind: 'review', title: `Email to ${r.name} is ready`, detail: r.subject || st.detail, action: review(r.email_id) });
    else if (st.key === 'followup') items.push({ ...base, priority: 3, kind: 'followup', title: `Follow-up for ${r.name}`, detail: st.detail, action: { label: 'Review', href: `/company/${r.id}` } });
    else if (st.key === 'error') items.push({ ...base, priority: 4, kind: 'error', title: `${r.name}: something went wrong`, detail: st.detail, action: { label: 'Retry', api: `/api/companies/${r.id}/retry` } });
    // Companies whose website could not be found are not a to-do: they sit in Today's quiet "Couldn't find a website" list.
  }
  return items.sort((a, b) => a.priority - b.priority);
}

// Starts work on a company now: through the worker if it is running, otherwise inside the app process.
export async function startCompany(id) {
  await query('UPDATE companies SET attempts=0, last_error=NULL WHERE id=$1', [id]);
  const w = await workerStatus();
  if (w.alive) return { queued: true, job: await enqueue('process_company', { companyId: id }), via: 'worker' };
  processCompany(id).catch((err) => log.error('background process failed', { companyId: id, error: err.message }));
  return { queued: false, via: 'app' };
}

async function spend() {
  // Cost is computed in JS from the price table (same function as everywhere else).
  const { rows } = await query(
    `SELECT model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, web_searches, company_id,
       (created_at AT TIME ZONE $1)::date = (now() AT TIME ZONE $1)::date AS is_today,
       date_trunc('month', created_at AT TIME ZONE $1) = date_trunc('month', now() AT TIME ZONE $1) AS is_month
     FROM api_usage`, [config.tz]);
  let today = 0; let month = 0; let total = 0;
  const per = new Map();
  for (const r of rows) {
    const c = costUsd(r);
    total += c;
    if (r.is_today) today += c;
    if (r.is_month) month += c;
    if (r.company_id) per.set(r.company_id, (per.get(r.company_id) || 0) + c);
  }
  const vals = [...per.values()];
  return { todayUsd: today, monthUsd: month, totalUsd: total, avgPerCompanyUsd: vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : 0, usdToInr: USD_TO_INR };
}

// Today's short "In progress" list, in plain words. Every company not yet emailed sits in exactly one group.
export function inProgress(rows) {
  const pick = (r, extra = {}) => ({ id: r.id, name: r.name, detail: r.status?.detail || null, ...extra });
  const g = { working: [], waiting: [], researched: [], writing: [], website: [], noEmail: [], notFit: [] };
  for (const r of rows) {
    if (r.status?.key === 'working') g.working.push(pick(r, { doing: r.status.label }));
    else if (r.stage === 'found') g.waiting.push(pick(r));
    else if (r.stage === 'researched') g.researched.push(pick(r));
    else if (r.stage === 'contact_found') g.writing.push(pick(r));
    else if (r.stage === 'domain_unverified') {
      const w = r.website_help || {};
      g.website.push(pick(r, { candidates: (w.candidates || []).slice(0, 3).map((c) => ({ url: c.url, why: c.why || null, title: c.title || null })), tried: (w.tried || []).slice(0, 3) }));
    } else if (r.stage === 'no_contact') g.noEmail.push(pick(r, { careers_url: r.careers_url || null }));
    else if (['skipped', 'suppressed'].includes(r.stage)) g.notFit.push(pick(r, { label: r.status?.label }));
  }
  return g;
}

export function mountViews(app, { wrap, idParam, COLUMNS }) {
  app.get('/api/home', wrap(async (_req, res) => {
    const settings = await getSettings();
    const { gmail, mode } = await providers();
    const rows = await companyRows();
    const list = await emailList();
    const { rows: [dj] } = await query(`SELECT status, finished_at, result, last_error FROM jobs WHERE dedupe_key=$1`, [`daily:${localDate()}`]);
    const { rows: [last] } = await query(`SELECT status, finished_at, created_at, last_error FROM jobs WHERE type='daily_run' ORDER BY id DESC LIMIT 1`);
    const { rows: [pt] } = await query(
      `SELECT COUNT(DISTINCT company_id)::int AS n FROM api_usage WHERE stage='research' AND (created_at AT TIME ZONE $1)::date = (now() AT TIME ZONE $1)::date`, [config.tz]);
    const money = await spend();
    // A rejected key or an empty Anthropic account shows on Today in one plain sentence, until a call works again.
    const { rows: [keyErr] } = await query(
      `SELECT e.detail->>'error' AS error, e.created_at FROM events e
       WHERE e.kind IN ('error', 'icp_error', 'resume_error', 'founders_error') AND e.created_at > now() - interval '24 hours'
         AND e.detail->>'error' ~* '(401|authentication|invalid x-api-key|credit balance|billing|402)'
         AND NOT EXISTS (SELECT 1 FROM api_usage u WHERE u.created_at > e.created_at)
       ORDER BY e.id DESC LIMIT 1`);
    // Their replies, newest per company: the ones waiting on Kartik first.
    const { rows: rep } = await query(
      `SELECT DISTINCT ON (r.company_id) r.id, r.company_id, c.name, r.body, r.received_at, r.state, r.kind, r.draft_email_id
       FROM replies r JOIN companies c ON c.id = r.company_id ORDER BY r.company_id, r.received_at DESC, r.id DESC`);
    const fresh = (at) => Date.now() - new Date(at).getTime() < 7 * 86400_000;
    const replyItems = rep.filter((r) => ['new', 'draft_ready', 'error'].includes(r.state) || fresh(r.received_at)).map((r) => ({
      id: r.company_id, name: r.name, snippet: r.body.slice(0, 400), at: r.received_at, reply_id: r.id, state: r.state,
      state_label: REPLY_STATE_LABELS[r.state], kind: r.kind, kind_label: REPLY_KIND_LABELS[r.kind] || null, draft_email_id: r.draft_email_id,
    })).sort((a, b) => (a.state === 'draft_ready' ? 0 : 1) - (b.state === 'draft_ready' ? 0 : 1) || new Date(b.at) - new Date(a.at));
    const counts = {};
    for (const r of rows) counts[r.status.key] = (counts[r.status.key] || 0) + 1;
    res.json({
      mode,
      key: { mock: config.mockMode, set: !!config.anthropicApiKey, problem: !config.mockMode && keyErr ? plainError(keyErr.error) : null },
      gmail: await gmail.status(),
      worker: await workerStatus(),
      run: {
        scheduleTime: settings.scheduleTime, tz: config.tz,
        nextRunAt: nextRunAt({ scheduleTime: settings.scheduleTime, ranToday: dj?.status === 'done' }),
        today: dj ? { status: dj.status, finishedAt: dj.finished_at, error: plainError(dj.last_error) } : null,
        last: last ? { status: last.status, at: last.finished_at || last.created_at, error: plainError(last.last_error) } : null,
        dailyLimit: settings.dailyLimit, researchedToday: pt.n, leftToday: Math.max(0, settings.dailyLimit - pt.n),
      },
      spend: { ...money, dailyBudgetUsd: settings.dailyBudgetUsd, monthlyBudgetUsd: settings.monthlyBudgetUsd },
      send: await sendStatus(),
      review: await reviewCounts(list),
      needs: needsYou(rows, list.rows),
      inProgress: inProgress(rows),
      emails: list.rows.map((m) => ({ id: m.id, company_id: m.company_id, company: m.company, kind: m.kind, tab: m.tab, to_email: m.to_email,
        subject: m.subject, sent_at: m.sent_at, scheduled_at: m.scheduled_at, reason: m.reason || null, replied: m.replied })),
      replies: [...replyItems, ...rows.filter((r) => (r.stage === 'replied' || r.stage === 'interview' || r.replied_at) && !rep.some((x) => Number(x.company_id) === Number(r.id)))
        .map((r) => ({ id: r.id, name: r.name, snippet: r.reply_snippet || null, at: r.replied_at, email_id: r.email_id }))],
      counts,
      columns: COLUMNS.map((col) => ({ key: col.key, title: col.title, items: rows.filter((r) => col.stages.includes(r.stage)) })),
      closed: rows.filter((r) => ['skipped', 'suppressed', 'no_contact'].includes(r.stage)),
    });
  }));

  app.get('/api/activity', wrap(async (req, res) => {
    const days = Math.max(1, Math.min(60, Number(req.query.days) || 14));
    const { rows: usage } = await query(
      `SELECT ((created_at AT TIME ZONE $1)::date)::text AS day, stage, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
         web_searches, web_fetches, company_id
       FROM api_usage WHERE created_at > now() - make_interval(days => $2)`, [config.tz, days]);
    const { rows: events } = await query(
      `SELECT ((e.created_at AT TIME ZONE $1)::date)::text AS day, e.created_at, e.kind, e.detail, e.company_id, c.name
       FROM events e LEFT JOIN companies c ON c.id=e.company_id
       WHERE e.created_at > now() - make_interval(days => $2) AND e.kind <> 'research_notes'
       ORDER BY e.created_at DESC`, [config.tz, days]);
    const map = new Map();
    const day = (d) => {
      if (!map.has(d)) map.set(d, { day: d, usd: 0, searches: 0, fetches: 0, calls: 0, byStage: {}, companies: new Set(), counts: {}, items: [] });
      return map.get(d);
    };
    for (const u of usage) {
      const d = day(u.day); const c = costUsd(u);
      d.usd += c; d.searches += u.web_searches; d.fetches += u.web_fetches; d.calls += 1;
      d.byStage[u.stage] = (d.byStage[u.stage] || 0) + c;
      if (u.company_id) d.companies.add(u.company_id);
    }
    const LABEL = { discovered: 'Found', stage: null, error: 'Error', eml_exported: 'Downloaded .eml', resume_tailored: 'Resume tailored',
      followup_drafted: 'Follow-up drafted', contact_rejected: 'Contact rejected', contact_unverified: 'Contact seen in search', domain_set: 'Website set', mock_send: 'Sent (demo)', mock_reply: 'Reply (demo)',
      email_sent: 'Sent from the dashboard', send_requested: 'Send pressed', send_error: 'Send failed', send_cancelled: 'Send cancelled', bounced: 'Bounced', sending_paused: 'Sending paused', sending_resumed: 'Sending resumed', review_cleared: 'Marked as checked' };
    for (const e of events) {
      const d = day(e.day);
      const kind = e.kind === 'stage' ? `stage:${e.detail?.stage}` : e.kind;
      d.counts[kind] = (d.counts[kind] || 0) + 1;
      const tl = timeline([e])[0];
      const label = tl?.label || LABEL[e.kind] || (e.kind.charAt(0).toUpperCase() + e.kind.slice(1)).replace(/_/g, ' ');
      if (d.items.length < 60) d.items.push({ at: e.created_at, companyId: e.company_id, company: e.name, label, detail: tl?.detail || (e.kind === 'error' ? plainError(e.detail?.error) : null), tone: e.kind === 'error' ? 'bad' : null });
    }
    const out = [...map.values()].sort((a, b) => b.day.localeCompare(a.day)).map((d) => ({ ...d, companies: d.companies.size }));
    res.json({ days: out, usdToInr: USD_TO_INR, mock: config.mockMode });
  }));

  app.get('/api/companies/:id/timeline', wrap(async (req, res) => {
    const { rows } = await query('SELECT kind, detail, created_at FROM events WHERE company_id=$1 ORDER BY id', [idParam(req)]);
    res.json({ items: timeline(rows) });
  }));

  app.get('/api/companies/:id/status', wrap(async (req, res) => {
    const [row] = await companyRows('c.id=$1', [idParam(req)]);
    if (!row) return res.status(404).json({ error: 'Not found' });
    res.json({ id: row.id, stage: row.stage, status: row.status, busy: row.busy, updated_at: row.updated_at });
  }));

  app.post('/api/companies/:id/retry', wrap(async (req, res) => {
    const id = idParam(req);
    res.json(await startCompany(id));
  }));

  // ---- tailored resume
  app.get('/api/companies/:id/resume', wrap(async (req, res) => {
    const id = idParam(req);
    const settings = await getSettings();
    const row = await getResumeRow(id);
    let base = null;
    try { base = loadBase().base; } catch (err) { return res.json({ available: false, error: err.message, tailorSetting: settings.tailorResume }); }
    res.json({
      available: true,
      tailorSetting: settings.tailorResume,
      using: settings.tailorResume && row?.use_tailored !== false ? 'tailored' : 'base',
      row: row && { use_tailored: row.use_tailored, role: row.role, field: row.field, why: row.why, changes: row.changes, validation: row.validation, file_name: row.file_name, pages: row.pages, error: row.error, updated_at: row.updated_at, built: !!row.tailored?.skills },
      base: { projects: base.projects.map((p) => p.name), skillGroups: base.skills.map((g) => g.label) },
      previewUrl: `/api/companies/${id}/resume/preview`,
      pdfUrl: `/api/companies/${id}/resume.pdf`,
    });
  }));

  app.post('/api/companies/:id/resume', wrap(async (req, res) => {
    const id = idParam(req);
    if (typeof req.body?.use_tailored !== 'boolean') throw Object.assign(new Error('use_tailored must be true or false'), { status: 400 });
    res.json({ row: await setUseTailored(id, req.body.use_tailored) });
  }));

  app.post('/api/companies/:id/resume/rebuild', wrap(async (req, res) => {
    const row = await buildTailoredResume(idParam(req));
    await logEvent(idParam(req), 'resume_rebuilt', {});
    res.json({ row });
  }));

  // The resume page in an iframe on the review screen: its own inline CSS, nothing else.
  app.get('/api/companies/:id/resume/preview', wrap(async (req, res) => {
    const id = idParam(req);
    const settings = await getSettings();
    const html = settings.tailorResume ? await resumePreviewHtml(id) : loadBase().html;
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'self'; base-uri 'none'");
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.type('html').send(html);
  }));

  app.get('/api/companies/:id/resume.pdf', wrap(async (req, res) => {
    const att = await attachmentFor(idParam(req));
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `${req.query.download ? 'attachment' : 'inline'}; filename="${att.filename.replace(/[^A-Za-z0-9_.-]/g, '_')}"`);
    res.setHeader('X-Resume-Kind', att.tailored ? 'tailored' : 'base');
    res.send(att.content);
  }));
}
