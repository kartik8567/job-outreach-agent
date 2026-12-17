// Pipeline orchestration. Every stage reads its input from Postgres and writes its output back, so a run
// can stop at any point and the next run picks up where it left off.
import { query } from '../db/pool.js';
import { getSettings, logEvent, withLock } from '../lib/store.js';
import { log } from '../lib/log.js';
import { discover } from './discover.js';
import { researchCompany } from './research.js';
import { findContact } from './contact.js';
import { writeEmail } from './writer.js';
import { autoDraftReady } from './drafts.js';
import { buildTailoredResume } from '../resume/service.js';
import { syncGmail, prepareFollowups } from './tracker.js';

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
      if (c.stage === 'found') await researchCompany(c.id);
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

// Picks up to `limit` companies: unfinished ones first, then the newest found ones.
export async function selectCompanies(limit) {
  const { rows } = await query(
    `SELECT c.id FROM companies c
     WHERE c.stage IN ('found','researched','contact_found') AND c.attempts < $2
       AND NOT EXISTS (SELECT 1 FROM suppression s WHERE s.domain = c.domain)
     ORDER BY CASE c.stage WHEN 'contact_found' THEN 0 WHEN 'researched' THEN 1 ELSE 2 END,
       (SELECT bool_or(j.match_reason ILIKE '%freshers%') FROM job_posts j WHERE j.company_id=c.id) DESC NULLS LAST,
       c.created_at DESC
     LIMIT $1`,
    [limit, MAX_ATTEMPTS],
  );
  return rows.map((r) => r.id);
}

export async function runPipeline({ limit, withDiscover = true, withSync = true } = {}) {
  const settings = await getSettings();
  const n = Number.isInteger(limit) ? limit : settings.dailyLimit;
  const report = { limit: n };
  if (withDiscover) report.discover = await discover();
  const ids = await selectCompanies(n);
  report.processed = [];
  for (const id of ids) report.processed.push({ id, stage: await processCompany(id) });
  report.drafts = await autoDraftReady();
  if (withSync) {
    report.sync = await syncGmail();
    report.followups = await prepareFollowups();
  }
  log.info('pipeline done', { limit: n, processed: report.processed.length });
  return report;
}
