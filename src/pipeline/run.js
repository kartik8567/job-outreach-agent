// Pipeline orchestration. Every stage reads its input from Postgres and writes its output back, so a run
// can stop at any point and the next run picks up where it left off.
import { query } from '../db/pool.js';
import { getSettings, logEvent, withLock } from '../lib/store.js';
import { log } from '../lib/log.js';
import { discover } from './discover.js';
import { scoreCandidates } from './score.js';
import { researchCompany } from './research.js';
import { findContact } from './contact.js';
import { writeEmail } from './writer.js';
import { skipIfContacted } from './contacted.js';
import { autoDraftReady } from './drafts.js';
import { buildTailoredResume } from '../resume/service.js';
import { syncGmail, prepareFollowups } from './tracker.js';
import { icpGate, screenCompany } from './icp.js';
import { progressReporter } from './progress.js';

const MAX_ATTEMPTS = 3;

// Moves one company forward until it is "email_ready" (or stops at no_contact / suppressed).
// The tailored resume is ready before Kartik reviews the email. A rendering problem never blocks the
// pipeline: the base resume is attached instead and the error is shown on the review screen.
async function tailorQuietly(companyId) {
  if (!(await getSettings()).tailorResume) return;
  try { await buildTailoredResume(companyId); } catch (err) { await logEvent(companyId, 'resume_error', { error: err.message }); }
}

// A per-company lock stops two processes (worker and CLI) from researching the same company at once.
export async function processCompany(companyId) {
  return withLock(`company:${companyId}`, () => advance(companyId), { ttlSeconds: 1200, onBusy: () => 'busy' });
}

async function advance(companyId) {
  for (let guard = 0; guard < 4; guard++) {
    const { rows: [c] } = await query('SELECT id, stage FROM companies WHERE id=$1', [companyId]);
    if (!c) return null;
    try {
      // Already emailed under another name, domain or address: skipped, never researched or written to again.
      if (['found', 'researched', 'contact_found'].includes(c.stage) && await skipIfContacted(c.id)) return 'skipped';
      if (c.stage === 'found') {
        // ICP + credibility gate: only companies at or above the threshold (or un-skipped by Kartik) are researched.
        if (!(await icpGate(c.id))) return 'skipped';
        await researchCompany(c.id);
      }
      else if (c.stage === 'researched') await findContact(c.id);
      else if (c.stage === 'contact_found') {
        await writeEmail(c.id, { force: true });
        await tailorQuietly(c.id);
      }
      else return c.stage;
    } catch (err) {
      await query('UPDATE companies SET attempts=attempts+1, last_error=$2, updated_at=now() WHERE id=$1', [c.id, err.message.slice(0, 500)]);
      await logEvent(c.id, 'error', { stage: c.stage, error: err.message });
      log.warn('company failed', { companyId: c.id, stage: c.stage, error: err.message });
      return 'error';
    }
  }
  return null;
}

// "Deep research this one": re-research a single company with web search (deep mode, up to 3 searches,
// minus any already spent on it), then carry it forward again (contact, email). Refused once the email is in
// Gmail, because a new brief could not change that draft.
export const DEEP_ALLOWED_STAGES = ['found', 'researched', 'contact_found', 'no_contact', 'email_ready'];
export async function deepResearch(companyId) {
  return withLock(`company:${companyId}`, async () => {
    const { rows: [c] } = await query('SELECT id, stage FROM companies WHERE id=$1', [companyId]);
    if (!c) throw new Error('Company not found');
    if (!DEEP_ALLOWED_STAGES.includes(c.stage)) throw new Error('The email is already in Gmail; deep research would not change it');
    const { rows: [e] } = await query("SELECT status FROM emails WHERE company_id=$1 AND kind='initial'", [companyId]);
    if (e && e.status !== 'ready') throw new Error('The email is already in Gmail; deep research would not change it');
    await query('UPDATE companies SET attempts=0, last_error=NULL WHERE id=$1', [companyId]);
    await logEvent(companyId, 'deep_research', { from_stage: c.stage });
    const r = await researchCompany(companyId, { mode: 'deep' });
    return { research: { mode: r.mode, searches: r.searches }, stage: await advance(companyId) };
  }, { ttlSeconds: 1200, onBusy: () => ({ busy: true }) });
}

// Picks up to `limit` companies: unfinished ones first, then the best-scored ones (see score.js).
// Split between tracks: up to `funded` recently funded startups, the rest from job posts; a track with too
// few candidates leaves its places to the other. One company is one lead, so a company is never picked twice.
export async function selectCompanies(limit, { funded = 0 } = {}) {
  await scoreCandidates();
  const { icpThreshold } = await getSettings();
  const pick = async (track, n, exclude = []) => {
    if (n <= 0) return [];
    const { rows } = await query(
      `SELECT c.id FROM companies c
       WHERE c.stage IN ('found','researched','contact_found') AND c.attempts < $2
         AND ($3::text IS NULL OR c.track = $3) AND NOT (c.id = ANY($4::bigint[]))
         AND NOT EXISTS (SELECT 1 FROM suppression s WHERE s.domain = c.domain)
         AND (c.stage <> 'found' OR c.icp_override OR c.icp_score IS NULL OR c.icp_score >= $5)
       ORDER BY CASE c.stage WHEN 'contact_found' THEN 0 WHEN 'researched' THEN 1 ELSE 2 END,
         c.score DESC, c.created_at DESC
       LIMIT $1`,
      [n, MAX_ATTEMPTS, track, exclude, icpThreshold],
    );
    return rows.map((r) => r.id);
  };
  const f = await pick('funded', Math.min(funded, limit));
  const j = await pick('job', limit - f.length, f);
  const rest = await pick(null, limit - f.length - j.length, [...f, ...j]);
  return [...j, ...f, ...rest];
}

// Scores companies that were found but never ICP-checked (free homepage fetch; a tiny Haiku call only when
// the site is ambiguous, capped per day). Failing ones are skipped with the reason before any research money is spent.
export async function screenNew(limit, { progress = null } = {}) {
  const { rows } = await query(`SELECT id, name FROM companies WHERE stage='found' AND icp_checked_at IS NULL AND NOT icp_override ORDER BY created_at DESC LIMIT $1`, [limit]);
  const out = { checked: 0, skipped: 0 };
  await progress?.step('icp', { total: rows.length, done: 0 });
  for (const r of rows) {
    await progress?.current({ id: r.id, name: r.name, doing: 'Checking if it fits you' });
    try {
      const x = await screenCompany(r.id);
      out.checked++;
      if (x?.action === 'skipped') out.skipped++;
    } catch (err) { log.warn('icp check failed', { companyId: r.id, error: err.message }); }
    if (progress) {
      const st = progress.data.steps.icp;
      progress.count('notFit', out.skipped - st.notFit);
      await progress.update('icp', { done: st.done + 1, fit: out.checked - out.skipped, notFit: out.skipped });
    }
  }
  await progress?.done('icp');
  return out;
}

const DOING = { found: 'Researching', researched: 'Looking for an email address', contact_found: 'Writing the email' };

// After one company: what happened to it, for the live counts.
async function tally(progress, id, result) {
  const { rows: [c] } = await query('SELECT stage FROM companies WHERE id=$1', [id]);
  const r = progress.data.steps;
  progress.update('research', { done: r.research.done + 1 });
  if (c?.stage === 'email_ready' || result === 'email_ready') {
    progress.count('emailsReady');
    progress.update('write', { total: r.write.total + 1, done: r.write.done + 1 });
  } else if (result === 'no_contact') progress.count('noEmail');
  else if (result === 'skipped') {
    const { rows: [ev] } = await query(`SELECT detail->>'by' AS by FROM events WHERE company_id=$1 AND kind='stage' ORDER BY id DESC LIMIT 1`, [id]);
    progress.count(ev?.by === 'duplicate check' ? 'alreadyEmailed' : 'notFit');
  } else if (result === 'error') {
    progress.count('errors');
    if (c?.stage === 'contact_found') progress.update('write', { total: r.write.total + 1 });
  }
}

// progress: a progressReporter (progress.js); the worker passes one tied to the job row so Today shows the run live.
export async function runPipeline({ limit, withDiscover = true, withSync = true, progress = progressReporter() } = {}) {
  const settings = await getSettings();
  const n = Number.isInteger(limit) ? limit : settings.dailyLimit;
  const report = { limit: n };
  const started = new Date(progress.data.startedAt);
  await progress.step('discover');
  if (withDiscover) report.discover = await discover();
  const { rows: [nf] } = await query('SELECT count(*)::int AS n FROM companies WHERE created_at >= $1', [started]);
  await progress.done('discover', { found: nf.n, skipped: !withDiscover });
  report.icp = await screenNew(n * 3, { progress });
  const ids = await selectCompanies(n, { funded: Math.min(settings.fundedPerDay ?? 0, n) });
  await progress.step('research', { total: ids.length, done: 0 });
  progress.data.steps.write.state = 'running';
  report.processed = [];
  for (const id of ids) {
    const { rows: [c] } = await query('SELECT name, stage FROM companies WHERE id=$1', [id]);
    await progress.current({ id, name: c?.name, doing: DOING[c?.stage] || 'Working on it' });
    const stage = await processCompany(id);
    report.processed.push({ id, stage });
    await tally(progress, id, stage);
  }
  await progress.done('research');
  await progress.done('write');
  await progress.current({ id: null, name: null, doing: withSync ? 'Saving drafts and checking Gmail for replies' : 'Saving drafts' });
  report.drafts = await autoDraftReady();
  if (withSync) {
    report.sync = await syncGmail();
    report.followups = await prepareFollowups();
  }
  await progress.finish();
  report.summary = progress.data.summary;
  log.info('pipeline done', { limit: n, processed: report.processed.length });
  return report;
}
