// Express app: dashboard pages + JSON API. All scraped text is rendered client-side with textContent.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { config, MODEL_PRESETS } from '../config.js';
import { query } from '../db/pool.js';
import { providers } from '../providers/index.js';
import { getSettings, saveSettings, setStage, logEvent, suppress } from '../lib/store.js';
import { normalizeDomain } from '../lib/domain.js';
import { costUsd, USD_TO_INR, PRICES, WEB_SEARCH_USD, estimateCost } from '../lib/pricing.js';
import { RESEARCH_MODES, modeCaps } from '../config.js';
import { ALERT_PLATFORMS, ALERTS_HELP } from '../sources/alerts.js';
import { deepResearch, DEEP_ALLOWED_STAGES } from '../pipeline/run.js';
import { workerStatus } from './views.js';
import { enqueue, recentJobs } from '../jobs/queue.js';
import { addCompanyManually } from '../pipeline/discover.js';
import { setCompanyDomain } from '../pipeline/domains.js';
import { screenCompany } from '../pipeline/icp.js';
import { ICP_RULE_LABELS } from '../lib/icp-rules.js';
import { refreshStoredChecker, briefSourceSet } from '../pipeline/checker.js';
import { findContacted, contactedReason } from '../pipeline/contacted.js';
import { emailTab, TAB_LABELS } from './emails.js';
import { cleanUrl } from '../pipeline/research.js';
import { writeEmail, saveEditedEmail } from '../pipeline/writer.js';
import { createGmailDraft, exportEml, GmailNotConnectedError } from '../pipeline/drafts.js';
import { requestSend, cancelSend, markReviewed, resumeSending, sendStatus, sendView } from '../pipeline/send.js';
import { initAuth, login, logout, requireAuth, sessionOf } from './auth.js';
import { startAuth, finishAuth, oauthConfigured } from '../providers/gmail/google.js';
import { log } from '../lib/log.js';
import { mountViews, companyRows, startCompany } from './views.js';
import { signature, loadProfile } from '../lib/profile.js';
import { autoFixEmail, freeFixEmail, fixEstimate, withinDailyBudget } from '../pipeline/autofix.js';
import { findWebsiteNow } from '../pipeline/website.js';
import { mountEmailRoutes } from './emails.js';
import { sourceNotes } from '../sources/jobapis.js';
import { mountLive } from './live.js';
import { repliesFor, redraftEstimateUsd, processReply } from '../pipeline/replies.js';

const safeSignature = () => { try { return signature(); } catch { return ''; } };

const here = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.resolve(here, '../../public');

export const COLUMNS = [
  { key: 'found', title: 'Waiting to be checked', stages: ['found', 'domain_unverified'] },
  { key: 'researched', title: 'Researched', stages: ['researched'] },
  { key: 'contact', title: 'Email address', stages: ['contact_found', 'no_contact'] },
  { key: 'ready', title: 'Email written', stages: ['email_ready'] },
  { key: 'drafted', title: 'Draft saved in Gmail', stages: ['drafted'] },
  { key: 'sent', title: 'Sent', stages: ['sent'] },
  { key: 'done', title: 'Replied', stages: ['replied', 'interview', 'rejected'] },
];

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const idParam = (req) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) throw Object.assign(new Error('Bad id'), { status: 400 });
  return id;
};

// Maps a Gmail-connect error to a short code the Settings page explains in plain English.
export function oauthFailureReason(message = '') {
  const m = String(message);
  if (/has not been used in project|is disabled|SERVICE_DISABLED|accessNotConfigured/i.test(m)) return 'api_disabled';
  if (/state is missing or expired/i.test(m)) return 'expired';
  if (/refresh token/i.test(m)) return 'no_refresh';
  if (/Scope not granted/i.test(m)) return 'scopes';
  if (/invalid_grant/i.test(m)) return 'expired';
  if (/invalid_client|unauthorized_client|redirect_uri_mismatch/i.test(m)) return 'client';
  return 'unknown';
}

const todayInTz = () => new Intl.DateTimeFormat('en-CA', { timeZone: config.tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());

async function costRows(where = '', params = []) {
  const { rows } = await query(
    `SELECT company_id, model, ((created_at AT TIME ZONE $1)::date)::text AS day,
       SUM(input_tokens)::bigint AS input_tokens, SUM(output_tokens)::bigint AS output_tokens,
       SUM(cache_read_tokens)::bigint AS cache_read_tokens, SUM(cache_write_tokens)::bigint AS cache_write_tokens, SUM(web_searches)::bigint AS web_searches, SUM(web_fetches)::bigint AS web_fetches
     FROM api_usage ${where} GROUP BY 1,2,3`,
    [config.tz, ...params],
  );
  return rows.map((r) => ({ ...r, usd: costUsd(r) }));
}

export async function costSummary() {
  const rows = await costRows();
  const byDay = new Map();
  const byCompany = new Map();
  let total = 0;
  for (const r of rows) {
    total += r.usd;
    const d = r.day; // YYYY-MM-DD in config.tz
    const day = byDay.get(d) || { day: d, usd: 0, searches: 0, input_tokens: 0, output_tokens: 0 };
    day.usd += r.usd; day.searches += r.web_searches; day.input_tokens += r.input_tokens; day.output_tokens += r.output_tokens;
    byDay.set(d, day);
    if (r.company_id) byCompany.set(r.company_id, (byCompany.get(r.company_id) || 0) + r.usd);
  }
  const companies = [...byCompany.values()];
  return {
    mode: config.mockMode ? 'simulated (mock mode: typical token counts, no real calls)' : 'actual (from API usage)',
    usd_to_inr: USD_TO_INR,
    total_usd: total,
    avg_per_company_usd: companies.length ? companies.reduce((a, b) => a + b, 0) / companies.length : 0,
    days: [...byDay.values()].sort((a, b) => b.day.localeCompare(a.day)).slice(0, 14),
    byCompany: Object.fromEntries(byCompany),
    prices: { models: PRICES, web_search_usd: WEB_SEARCH_USD },
  };
}

export function createApp() {
  initAuth();
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', false);
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    next();
  });
  app.use(express.json({ limit: '200kb' }));

  app.get('/healthz', wrap(async (_req, res) => {
    await query('SELECT 1');
    res.json({ ok: true, mock: config.mockMode });
  }));

  // ---- public: login page + static assets
  app.get('/favicon.ico', (_req, res) => res.status(204).end());
  app.get('/login', (req, res) => (sessionOf(req) ? res.redirect('/') : res.sendFile(path.join(PUBLIC, 'login.html'))));
  app.post('/api/login', login);
  app.post('/api/logout', logout);
  // The writing rules are pure code with no imports: the review screen runs the same checks live as you type.
  app.get('/assets/rules.js', (_req, res) => {
    res.type('application/javascript');
    res.sendFile(path.resolve(here, '../pipeline/rules.js'));
  });
  app.use('/assets', express.static(path.join(PUBLIC, 'assets'), { maxAge: 0, setHeaders: (res) => res.setHeader('Cache-Control', 'no-cache') }));
  // Self-hosted UI kit (Tabler CSS, MIT). Same revalidation rule as /assets; nothing is loaded from a CDN.
  app.use('/vendor', express.static(path.join(PUBLIC, 'vendor'), { maxAge: 0, index: false, setHeaders: (res) => res.setHeader('Cache-Control', 'no-cache') }));

  // ---- Gmail OAuth callback: protected by the one-time state + PKCE verifier (cookie may be on another host name)
  // Any failure goes back to Settings with a short reason code; the technical detail stays in the server log.
  app.get('/oauth/google/callback', wrap(async (req, res) => {
    const fail = (reason, detail) => {
      log.warn('gmail connect failed', { reason, detail });
      res.redirect(`${config.publicBaseUrl}/settings?gmail=error&reason=${reason}#gmail`);
    };
    if (req.query.error) return fail(String(req.query.error) === 'access_denied' ? 'denied' : 'cancelled', String(req.query.error));
    try {
      const email = await finishAuth({ code: String(req.query.code || ''), state: String(req.query.state || '') });
      log.info('gmail connected', { email });
      res.redirect(`${config.publicBaseUrl}/settings?gmail=connected`);
    } catch (err) {
      fail(oauthFailureReason(err.message), err.message);
    }
  }));

  // ---- everything below needs a session
  app.use(requireAuth);
  app.get('/', (_req, res) => res.sendFile(path.join(PUBLIC, 'index.html')));
  app.get('/company/:id', (_req, res) => res.sendFile(path.join(PUBLIC, 'company.html')));
  app.get('/settings', (_req, res) => res.sendFile(path.join(PUBLIC, 'settings.html')));
  app.get('/activity', (_req, res) => res.sendFile(path.join(PUBLIC, 'activity.html')));
  app.get('/emails', (_req, res) => res.sendFile(path.join(PUBLIC, 'emails.html')));
  app.get('/review', (_req, res) => res.sendFile(path.join(PUBLIC, 'review.html')));
  app.get('/board', (_req, res) => res.sendFile(path.join(PUBLIC, 'board.html')));

  app.get('/oauth/google/start', wrap(async (_req, res) => {
    if (config.mockMode) return res.redirect('/settings?gmail=mock');
    if (!oauthConfigured()) return res.status(400).send('Set GOOGLE_OAUTH_CLIENT_ID, GOOGLE_OAUTH_CLIENT_SECRET and TOKEN_ENC_KEY first (docs/GMAIL_SETUP.md).');
    res.redirect(startAuth());
  }));

  app.get('/api/board', wrap(async (_req, res) => {
    const { rows } = await query(
      `SELECT c.id, c.name, c.domain, c.stage, c.careers_url, c.last_error, c.attempts, c.updated_at, c.source,
         (SELECT title FROM job_posts j WHERE j.company_id=c.id ORDER BY created_at LIMIT 1) AS job_title,
         (SELECT email FROM contacts k WHERE k.company_id=c.id AND k.is_primary) AS contact_email,
         e.needs_review, e.status AS email_status, e.sent_at, e.replied_at,
         (SELECT status FROM emails f WHERE f.company_id=c.id AND f.kind='followup') AS followup_status
       FROM companies c LEFT JOIN emails e ON e.company_id=c.id AND e.kind='initial'
       ORDER BY c.updated_at DESC`,
    );
    const statusById = new Map((await companyRows()).map((r) => [r.id, r.status]));
    const { gmail, mode } = await providers();
    const costs = await costSummary();
    const settings = await getSettings();
    res.json({
      mode,
      gmail: await gmail.status(),
      settings: { dailyLimit: settings.dailyLimit, scheduleTime: settings.scheduleTime, models: settings.models },
      columns: COLUMNS.map((col) => ({ ...col, items: rows.filter((r) => col.stages.includes(r.stage)).map((r) => ({ ...r, status: statusById.get(r.id) })) })),
      skipped: rows.filter((r) => ['skipped', 'suppressed'].includes(r.stage)),
      costs: { today: costs.days.find((d) => d.day === todayInTz()) || { day: todayInTz(), usd: 0, searches: 0, input_tokens: 0, output_tokens: 0 }, total_usd: costs.total_usd, avg_per_company_usd: costs.avg_per_company_usd, mode: costs.mode, usd_to_inr: costs.usd_to_inr, byCompany: costs.byCompany },
      jobs: await recentJobs(8),
    });
  }));

  app.get('/api/costs', wrap(async (_req, res) => res.json(await costSummary())));

  app.get('/api/companies/:id', wrap(async (req, res) => {
    const id = idParam(req);
    const { rows: [company] } = await query('SELECT * FROM companies WHERE id=$1', [id]);
    if (!company) return res.status(404).json({ error: 'Not found' });
    const [posts, brief, contacts, emails, events, costs] = await Promise.all([
      query('SELECT id, url, title, location, source, match_reason, posted_at FROM job_posts WHERE company_id=$1 ORDER BY created_at', [id]),
      query("SELECT brief, sources, dropped, model, updated_at, usage->>'mode' AS mode FROM research_briefs WHERE company_id=$1", [id]),
      query('SELECT * FROM contacts WHERE company_id=$1 ORDER BY is_primary DESC, score DESC', [id]),
      query('SELECT * FROM emails WHERE company_id=$1 ORDER BY id', [id]),
      query('SELECT kind, detail, created_at FROM events WHERE company_id=$1 ORDER BY id DESC LIMIT 60', [id]),
      costRows('WHERE company_id=$2', [id]),
    ]);
    const { mode, gmail } = await providers();
    const { rows: people } = await query('SELECT name, role, source_url, github_login, email, email_source_url FROM company_people WHERE company_id=$1 ORDER BY id', [id]);
    // Stored fact checks are re-verified in code for display (no model call, nothing written).
    const srcs = brief.rows[0]?.brief ? briefSourceSet(brief.rows[0].brief) : new Set();
    for (const p of posts.rows) if (p.url) srcs.add(cleanUrl(p.url));
    const prof = loadProfile();
    // An answer to their reply may also quote their message (source gmail:<message id>).
    const replySrcs = new Set(srcs);
    for (const r of (await query('SELECT gmail_message_id FROM replies WHERE company_id = $1', [id])).rows) replySrcs.add(`gmail:${r.gmail_message_id}`);
    for (const e of emails.rows) if (e.checker) e.checker = refreshStoredChecker(e.checker, { profile: prof, sources: e.kind === 'reply' ? replySrcs : srcs, fundingUrl: company.funding?.url || null });
    const sendNow = await sendStatus();
    const send = {};
    for (const e of emails.rows) send[e.id] = await sendView({ ...e, domain: company.domain }, sendNow);
    // One category per email (the same as the Emails page), and whether this company was already emailed
    // (its own sent email, or the same company under another name, domain or address).
    const followupDays = (await getSettings()).followupDays;
    const categories = {};
    const fu = emails.rows.find((x) => x.kind === 'followup');
    for (const e of emails.rows) {
      const parent = e.parent_id ? emails.rows.find((x) => x.id === e.parent_id) : null;
      const t = await emailTab({ ...e, stage: company.stage, company_replied: ['replied', 'interview'].includes(company.stage),
        followup_id: e.kind === 'initial' ? fu?.id || null : null, parent_status: parent?.status || null }, sendNow, { followupDays });
      categories[e.id] = { ...t, label: TAB_LABELS[t.tab] };
    }
    const own = emails.rows.find((x) => x.kind === 'initial');
    const contacted = await findContacted({ emailId: own && !own.sent_at && !['sent', 'replied'].includes(own.status) ? own.id : null, companyId: id, name: company.name, domain: company.domain, toEmail: own?.to_email || null });
    res.json({
      company, mode, gmail: await gmail.status(),
      jobPosts: posts.rows, research: brief.rows[0] || null, contacts: contacts.rows, emails: emails.rows, events: events.rows,
      people, send, categories, contacted, sendStatus: sendNow, fromEmail: config.fromEmail, fixEstimate: await fixEstimate(),
      replies: await repliesFor(id), replyRedraftUsd: redraftEstimateUsd(),
      cost_usd: costs.reduce((a, r) => a + r.usd, 0), usd_to_inr: USD_TO_INR,
      signature: safeSignature(),
    });
  }));

  app.post('/api/companies', wrap(async (req, res) => {
    const c = await addCompanyManually(req.body || {});
    // Already emailed (this row, or the same company under another name or address): say so, never start it again.
    const dup = c.contacted || (!c.created ? await findContacted({ companyId: c.id }) : null);
    if (dup) return res.status(200).json({ id: dup.company_id || c.id, created: false, contacted: dup, message: contactedReason(dup) });
    if (req.body?.process) await enqueue('process_company', { companyId: c.id });
    res.status(201).json({ id: c.id, created: c.created });
  }));

  app.post('/api/companies/:id/process', wrap(async (req, res) => {
    res.json(await startCompany(idParam(req)));
  }));

  // Spend search money on one company Kartik cares about: deep research (up to 3 web searches) for it alone.
  app.post('/api/companies/:id/deep-research', wrap(async (req, res) => {
    const id = idParam(req);
    const { rows: [c] } = await query('SELECT stage FROM companies WHERE id=$1', [id]);
    if (!c) throw Object.assign(new Error('Not found'), { status: 404 });
    if (!DEEP_ALLOWED_STAGES.includes(c.stage)) throw Object.assign(new Error('The email is already in Gmail; deep research would not change it'), { status: 409 });
    const est = estimateCost('deep', 1);
    const w = await workerStatus();
    if (w.alive) return res.status(202).json({ queued: true, job: await enqueue('deep_research', { companyId: id }), via: 'worker', estimate_usd: est.perCompanyUsd, estimate_inr: est.perCompanyInr });
    deepResearch(id).catch((err) => log.error('deep research failed', { companyId: id, error: err.message }));
    res.status(202).json({ queued: false, via: 'app', estimate_usd: est.perCompanyUsd, estimate_inr: est.perCompanyInr });
  }));

  app.post('/api/companies/:id/regenerate', wrap(async (req, res) => {
    const email = await writeEmail(idParam(req), { force: true });
    res.json({ email });
  }));

  // Company found through a job aggregator: Kartik sets the company's own website, then it can be researched.
  app.post('/api/companies/:id/website', wrap(async (req, res) => {
    const id = idParam(req);
    const website = String(req.body?.website || '').trim();
    if (!website) throw Object.assign(new Error('Enter the company website'), { status: 400 });
    res.json(await setCompanyDomain(id, { website, how: 'set by Kartik' }));
  }));

  // One click: look for the website again, with one web search for this company.
  app.post('/api/companies/:id/find-website', wrap(async (req, res) => {
    res.json(await findWebsiteNow(idParam(req), { canSpend: async (worst) => withinDailyBudget(worst) }));
  }));

  app.post('/api/companies/:id/contact', wrap(async (req, res) => {
    const id = idParam(req);
    const email = String(req.body?.email || '').trim().toLowerCase();
    const sourceUrl = String(req.body?.source_url || '').trim();
    if (!/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(email)) throw Object.assign(new Error('Enter a valid email'), { status: 400 });
    if (!/^https?:\/\//i.test(sourceUrl)) throw Object.assign(new Error('Add the public page where this address is published'), { status: 400 });
    await query('UPDATE contacts SET is_primary=false WHERE company_id=$1', [id]);
    await query(
      `INSERT INTO contacts(company_id, email, name, role, source_url, source_kind, score, is_primary) VALUES ($1,$2,$3,$4,$5,'added_by_kartik',99,true)
       ON CONFLICT (company_id, email) DO UPDATE SET is_primary=true, source_url=EXCLUDED.source_url, name=COALESCE(EXCLUDED.name, contacts.name)`,
      [id, email, req.body?.name || null, req.body?.role || null, sourceUrl],
    );
    const { rows: [c] } = await query('SELECT stage FROM companies WHERE id=$1', [id]);
    if (['no_contact', 'researched'].includes(c.stage)) await setStage(id, 'contact_found', { email, source_url: sourceUrl, by: 'kartik' });
    res.json({ ok: true });
  }));

  // Re-scores one company against the ICP rules (free code checks only; never moves its stage).
  app.post('/api/companies/:id/icp', wrap(async (req, res) => {
    const r = await screenCompany(idParam(req), { apply: false, useModel: false });
    if (!r) throw Object.assign(new Error('Not found'), { status: 404 });
    res.json({ icp: r });
  }));

  app.post('/api/companies/:id/skip', wrap(async (req, res) => {
    const id = idParam(req);
    await query(`UPDATE companies SET icp = CASE WHEN icp IS NULL THEN NULL ELSE icp - 'skipped_by_icp' - 'skip_reason' END WHERE id=$1`, [id]);
    await setStage(id, 'skipped', { by: 'kartik' });
    res.json({ ok: true });
  }));

  app.post('/api/companies/:id/unskip', wrap(async (req, res) => {
    const id = idParam(req);
    const { rows: [c] } = await query('SELECT domain FROM companies WHERE id=$1', [id]);
    const { rowCount } = await query('SELECT 1 FROM suppression WHERE domain=$1', [c.domain]);
    if (rowCount) throw Object.assign(new Error('Domain is suppressed; remove it from the suppression list first'), { status: 409 });
    const { rows: [e] } = await query(`SELECT status FROM emails WHERE company_id=$1 AND kind='initial'`, [id]);
    const { rows: [b] } = await query('SELECT 1 AS x FROM research_briefs WHERE company_id=$1', [id]);
    const stage = e ? { ready: 'email_ready', drafted: 'drafted', sent: 'sent', replied: 'replied' }[e.status] : !c.domain ? 'domain_unverified' : b ? 'researched' : 'found';
    // Un-skipping overrides the ICP check: Kartik decided this company is worth it.
    await query(`UPDATE companies SET attempts=0, last_error=NULL, icp_override=true, icp = CASE WHEN icp IS NULL THEN NULL ELSE icp - 'skipped_by_icp' - 'skip_reason' END WHERE id=$1`, [id]);
    await setStage(id, stage, { by: 'kartik', action: 'unskip' });
    res.json({ ok: true, stage });
  }));

  app.post('/api/companies/:id/outcome', wrap(async (req, res) => {
    const id = idParam(req);
    const outcome = req.body?.outcome;
    if (!['interview', 'rejected'].includes(outcome)) throw Object.assign(new Error('outcome must be interview or rejected'), { status: 400 });
    await setStage(id, outcome, { by: 'kartik' });
    res.json({ ok: true });
  }));

  app.put('/api/emails/:id', wrap(async (req, res) => {
    const subject = String(req.body?.subject || '').trim();
    const body = String(req.body?.body || '').trim();
    if (!subject || !body) throw Object.assign(new Error('Subject and body are required'), { status: 400 });
    res.json({ email: await saveEditedEmail(idParam(req), { subject, body }) });
  }));

  app.post('/api/emails/:id/draft', wrap(async (req, res) => {
    const id = idParam(req);
    try {
      const out = await createGmailDraft(id);
      res.json({ ok: true, draft: out });
    } catch (err) {
      if (err instanceof GmailNotConnectedError) return res.json({ ok: false, fallback: 'eml', url: `/api/emails/${id}/eml` });
      throw err;
    }
  }));

  // Send one email from Kartik's Gmail. Only this authenticated route can start a send; a Send pressed within
  // the 4-minute gap is queued and the worker sends it at its slot.
  app.post('/api/emails/:id/send', wrap(async (req, res) => {
    const out = await requestSend(idParam(req));
    res.json({ ok: true, ...out });
  }));
  app.post('/api/emails/:id/send/cancel', wrap(async (req, res) => res.json(await cancelSend(idParam(req)))));
  // A new draft for one of their replies (paid: one Haiku draft + the fact check). Never sends.
  app.post('/api/replies/:id/regenerate', wrap(async (req, res) => {
    if (!(await withinDailyBudget(redraftEstimateUsd()))) throw Object.assign(new Error("Today's API budget would be exceeded; raise it in Settings or edit the draft yourself"), { status: 429, code: 'budget' });
    const out = await processReply(idParam(req), { regenerate: true });
    res.json({ ok: true, ...out });
  }));
  // "Fix (free)": code repairs only, no model call.
  app.post('/api/emails/:id/autofix', wrap(async (req, res) => {
    const out = await freeFixEmail(idParam(req));
    res.json({ ok: true, free: true, ...out });
  }));
  // Paid rewrite (writer + checker, within today's budget). Refused unless a fact problem is left after the free fix.
  app.post('/api/emails/:id/rewrite', wrap(async (req, res) => {
    const email = await autoFixEmail(idParam(req), { maxAttempts: 2 });
    res.json({ ok: true, email });
  }));
  app.post('/api/emails/:id/reviewed', wrap(async (req, res) => res.json(await markReviewed(idParam(req)))));
  app.post('/api/send/resume', wrap(async (_req, res) => res.json(await resumeSending())));
  app.get('/api/send/status', wrap(async (_req, res) => res.json(await sendStatus())));

  app.get('/api/emails/:id/eml', wrap(async (req, res) => {
    const { filename, raw } = await exportEml(idParam(req));
    res.setHeader('Content-Type', 'message/rfc822');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(raw);
  }));

  app.get('/api/settings', wrap(async (_req, res) => {
    const { gmail, mode } = await providers();
    const settings = await getSettings();
    res.json({
      settings, presets: MODEL_PRESETS, mode, gmail: await gmail.status(),
      gmailConfigured: oauthConfigured(), fromEmail: config.fromEmail, resumePdfPath: config.resumePdfPath,
      limits: config.limits, prices: PRICES, webSearchUsd: WEB_SEARCH_USD, usdToInr: USD_TO_INR,
      // Research depth control: settings.researchMode is one of these keys; PUT /api/settings { researchMode }.
      researchModes: RESEARCH_MODES.map((key) => {
        const s = settings;
        const est = estimateCost(key, s.dailyLimit);
        return { key, label: { free: 'Free', lean: 'Lean', deep: 'Deep' }[key], caps: modeCaps(key, { dailyLimit: s.dailyLimit }),
          perCompanyUsd: est.perCompanyUsd, perCompanyInr: est.perCompanyInr, perDayUsd: est.perDayUsd, perMonthUsd: est.perMonthUsd, perMonthInr: est.perMonthInr,
          hint: { free: 'No web search. Reads only the company\'s own site and GitHub.', lean: 'At most 1 search, only when their site is thin.', deep: 'Up to 3 searches per company (news, LinkedIn posts, GitHub).' }[key] };
      }),
      alertPlatforms: Object.entries(ALERT_PLATFORMS).map(([key, p]) => ({ key, label: p.label, senders: p.senders })),
      send: await sendStatus(),
      alertsHelp: ALERTS_HELP,
      icpRuleLabels: ICP_RULE_LABELS,
      jobApis: sourceNotes(),
    });
  }));

  app.put('/api/settings', wrap(async (req, res) => {
    try {
      res.json({ settings: await saveSettings(req.body || {}) });
    } catch (err) {
      throw Object.assign(err, { status: 400 });
    }
  }));

  app.post('/api/gmail/disconnect', wrap(async (_req, res) => {
    const { gmail } = await providers();
    await gmail.disconnect();
    res.json({ ok: true });
  }));

  app.get('/api/suppression', wrap(async (_req, res) => {
    res.json({ items: (await query('SELECT * FROM suppression ORDER BY created_at DESC')).rows });
  }));
  app.post('/api/suppression', wrap(async (req, res) => {
    const d = normalizeDomain(req.body?.domain || '');
    if (!d) throw Object.assign(new Error('Enter a domain'), { status: 400 });
    await suppress(d, String(req.body?.reason || 'Added by Kartik').slice(0, 200));
    res.json({ ok: true, domain: d });
  }));
  app.delete('/api/suppression/:domain', wrap(async (req, res) => {
    await query('DELETE FROM suppression WHERE domain=$1', [normalizeDomain(req.params.domain)]);
    res.json({ ok: true });
  }));

  app.post('/api/run', wrap(async (req, res) => {
    const type = req.body?.type;
    if (!['pipeline', 'discover', 'sync_gmail'].includes(type)) throw Object.assign(new Error('Unknown run type'), { status: 400 });
    const limit = req.body?.limit != null ? Number(req.body.limit) : undefined;
    if (limit !== undefined && (!Number.isInteger(limit) || limit < 0 || limit > 50)) throw Object.assign(new Error('limit must be 0-50'), { status: 400 });
    // One run at a time: pressing Run now while a run is queued or running shows that run instead of starting another.
    if (type === 'pipeline') {
      const { rows: [busy] } = await query(`SELECT id FROM jobs WHERE type IN ('pipeline','daily_run') AND status IN ('queued','running') ORDER BY id DESC LIMIT 1`);
      if (busy) return res.json({ job: busy.id, already: true });
    }
    res.json({ job: await enqueue(type, { limit }) });
  }));

  // ---- mock-only helpers so the demo can show the Sent / Replied / follow-up flow without real Gmail
  app.post('/api/mock/emails/:id/simulate-send', wrap(async (req, res) => {
    if (!config.mockMode) return res.status(404).json({ error: 'Mock mode only' });
    const { gmail } = await providers();
    const { rows: [e] } = await query('SELECT * FROM emails WHERE id=$1', [idParam(req)]);
    if (!e?.gmail_draft_id || e.status !== 'drafted') throw Object.assign(new Error('No draft to send'), { status: 400 });
    const daysAgo = Math.max(0, Math.min(30, Number(req.body?.daysAgo || 0)));
    await gmail.simulateSend(e.gmail_draft_id, new Date(Date.now() - daysAgo * 86400_000));
    await logEvent(e.company_id, 'mock_send', { daysAgo });
    res.json({ job: await enqueue('sync_gmail', {}) });
  }));
  app.post('/api/mock/emails/:id/simulate-reply', wrap(async (req, res) => {
    if (!config.mockMode) return res.status(404).json({ error: 'Mock mode only' });
    const { gmail } = await providers();
    const { rows: [e] } = await query('SELECT * FROM emails WHERE id=$1', [idParam(req)]);
    if (!e?.gmail_thread_id || e.status !== 'sent') throw Object.assign(new Error('Send the email first'), { status: 400 });
    await gmail.simulateReply(e.gmail_thread_id, { from: String(req.body?.from || e.to_email).slice(0, 200), text: String(req.body?.text || 'Thanks Kartik, can we talk on Friday?').slice(0, 2000) });
    await logEvent(e.company_id, 'mock_reply', {});
    res.json({ job: await enqueue('sync_gmail', {}) });
  }));

  mountViews(app, { wrap, idParam, COLUMNS });
  mountLive(app, { wrap });
  mountEmailRoutes(app, { wrap, idParam });

  app.use((req, res) => res.status(404).json({ error: 'Not found' }));
  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => {
    const status = err.status || 500;
    if (status >= 500) log.error('request failed', { error: err.message });
    res.status(status).json({ error: status >= 500 && !config.mockMode ? `Server error: ${err.message}` : err.message });
  });
  return app;
}
