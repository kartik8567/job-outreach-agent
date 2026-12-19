// What the pipeline is doing right now, for the run panel on Today and the "Working" pill on every page.
// GET /api/run/live           -> the latest run: steps with counts, the company being worked on, the last actions,
//                                elapsed time, a plain problem sentence (worker down, step failed) and, once done, a summary.
// GET /api/run/live?brief=1   -> only whether something is running (cheap; polled by every page).
import { query } from '../db/pool.js';
import { plainError } from '../lib/status.js';
import { feedSentence } from '../lib/feed.js';
import { summaryLine, STEPS } from '../pipeline/progress.js';
import { workerStatus } from './views.js';
import { emailList, queueOrder } from './emails.js';

const RUN_TYPES = ['pipeline', 'daily_run'];
const SHOW_DONE_MS = 2 * 3600_000; // a finished run's summary stays on Today for 2 hours
const STALL_MS = 10 * 60_000;

export const STEP_LABELS = {
  discover: 'Finding new companies',
  icp: 'Checking which ones fit you',
  research: 'Researching',
  write: 'Writing emails',
};

async function latestRun() {
  const { rows: [job] } = await query(
    `SELECT id, type, status, attempts, max_attempts, created_at, locked_at, finished_at, last_error, progress, result
     FROM jobs WHERE type = ANY($1::text[]) ORDER BY id DESC LIMIT 1`, [RUN_TYPES]);
  return job || null;
}

async function companyJobs() {
  const { rows } = await query(
    `SELECT j.id, j.status, c.id AS company_id, c.name FROM jobs j LEFT JOIN companies c ON c.id = (j.payload->>'companyId')::bigint
     WHERE j.type IN ('process_company', 'deep_research') AND j.status IN ('queued', 'running') ORDER BY j.id`);
  return rows;
}

export async function feedSince(since, limit = 10, until = null) {
  const { rows } = await query(
    `SELECT e.id, e.kind, e.detail, e.created_at, e.company_id, c.name FROM events e LEFT JOIN companies c ON c.id = e.company_id
     WHERE e.created_at >= $1 AND ($3::timestamptz IS NULL OR e.created_at <= $3) AND e.kind IN ('discovered','icp','stage','domain_set','website_search','error','resume_tailored',
       'lead_after_contact','send_requested','email_sent','send_error','send_held','followup_drafted','bounced')
     ORDER BY e.id DESC LIMIT $2`, [since, limit * 3, until]);
  const out = [];
  for (const e of rows) {
    const s = feedSentence(e);
    if (!s) continue;
    if (out.length && out[out.length - 1].text === s.text) continue;
    out.push({ at: e.created_at, companyId: e.company_id, ...s });
    if (out.length >= limit) break;
  }
  return out;
}

// Steps for a run without stored progress (a run started by older code): counts from the events since it began.
async function stepsFromEvents(since, until) {
  const { rows: [c] } = await query(
    `SELECT count(*) FILTER (WHERE kind='discovered')::int AS found,
       count(*) FILTER (WHERE kind='icp')::int AS checked,
       count(*) FILTER (WHERE kind='icp' AND (detail->>'pass')::boolean)::int AS fit,
       count(*) FILTER (WHERE kind='icp' AND NOT (detail->>'pass')::boolean)::int AS not_fit,
       count(*) FILTER (WHERE kind='stage' AND detail->>'stage'='researched')::int AS researched,
       count(*) FILTER (WHERE kind='stage' AND detail->>'stage'='email_ready')::int AS written,
       count(*) FILTER (WHERE kind='stage' AND detail->>'stage'='no_contact')::int AS no_email,
       count(*) FILTER (WHERE kind='error')::int AS errors
     FROM events WHERE created_at >= $1 AND created_at <= $2`, [since, until]);
  return {
    steps: {
      discover: { state: c.checked || c.researched ? 'done' : 'running', found: c.found },
      icp: { state: c.researched ? 'done' : c.checked ? 'running' : 'waiting', done: c.checked, total: 0, fit: c.fit, notFit: c.not_fit },
      research: { state: c.researched ? 'running' : 'waiting', done: c.researched, total: 0 },
      write: { state: c.written ? 'running' : 'waiting', done: c.written, total: 0 },
    },
    counts: { emailsReady: c.written, notFit: c.not_fit, noEmail: c.no_email, errors: c.errors },
    found: c.found,
  };
}

function stepView(key, s = {}) {
  const label = STEP_LABELS[key];
  let detail = '';
  if (key === 'discover') detail = s.state === 'waiting' ? '' : s.skipped ? 'skipped this time' : `${s.found || 0} found`;
  else if (s.total) detail = key === 'write' ? `${s.done || 0} of ${s.total} written` : `${s.done || 0} of ${s.total}`;
  else if (s.done) detail = key === 'write' ? `${s.done} written` : `${s.done} done`;
  else if (s.state === 'done') detail = key === 'icp' ? 'none new to check' : key === 'research' ? 'nothing to research' : 'none written';
  if (key === 'icp' && (s.fit || s.notFit)) detail += ` · ${s.fit || 0} fit, ${s.notFit || 0} not a fit`;
  return { key, label, state: s.state || 'waiting', detail };
}

export async function runLive({ brief = false, now = Date.now() } = {}) {
  const [job, worker, others] = await Promise.all([latestRun(), workerStatus(), companyJobs()]);
  const active = !!job && ['queued', 'running'].includes(job.status);
  const othersActive = others.length > 0;
  const label = active
    ? (job.status === 'queued' ? (worker.alive ? 'Starting the run' : 'Run waiting for the worker') : 'Run in progress')
    : othersActive ? `Working on ${others.length === 1 ? others[0].name || '1 company' : `${others.length} companies`}` : null;
  const base = { active: active || othersActive, label, worker: { alive: worker.alive } };
  if (brief) return base;

  // locked_at is a heartbeat (touched every 30 s), so the start is the progress start, else when the job was created.
  const started = job ? new Date(job.progress?.startedAt || job.created_at) : null;
  const ended = job?.finished_at ? new Date(job.finished_at) : null;
  const recent = job && !active && ended && now - ended.getTime() < SHOW_DONE_MS;
  const out = { ...base, show: active || othersActive || !!recent, job: null, steps: [], current: null, feed: [], problem: null, summary: null };

  if (job && (active || recent || job.status === 'failed')) {
    const p = job.progress || null;
    const fallback = p ? null : await stepsFromEvents(started, ended || new Date(now));
    const steps = p ? p.steps : fallback.steps;
    out.job = { id: job.id, type: job.type, status: job.status, createdAt: job.created_at, startedAt: job.status === 'queued' ? null : started, finishedAt: ended,
      elapsedMs: job.status === 'queued' ? 0 : (ended ? ended.getTime() : now) - started.getTime() };
    out.steps = STEPS.map((k) => stepView(k, active ? steps[k] : job.status === 'done' ? { ...steps[k], state: 'done' } : { ...steps[k], state: steps[k]?.state === 'running' ? 'failed' : steps[k]?.state }));
    out.current = active && p?.current?.name ? p.current : active && p?.current?.doing ? p.current : null;
    out.feed = await feedSince(job.status === 'queued' ? new Date(job.created_at) : started, 10, ended);
    if (job.status === 'done') {
      const s = p?.summary || job.result?.summary || { ...(fallback?.counts || {}), found: fallback?.found || 0 };
      out.summary = { ...s, line: summaryLine(s, out.job.elapsedMs) };
    }
    if (job.status === 'queued' && !worker.alive) out.problem = 'The worker is not running, so the run cannot start. Start it with: docker compose up -d worker';
    else if (job.status === 'queued' && job.attempts > 0) out.problem = `The last try stopped with a problem and will be retried: ${plainError(job.last_error)}`;
    else if (job.status === 'failed') out.problem = `The run stopped: ${plainError(job.last_error) || 'unknown problem'}. Press Run now to try again.`;
    else if (job.status === 'running' && !worker.alive) out.problem = 'The worker stopped in the middle of the run. Start it again (docker compose up -d worker); the run picks up where it stopped.';
    else if (job.status === 'running') {
      const last = out.feed[0]?.at ? new Date(out.feed[0].at).getTime() : started.getTime();
      if (now - last > STALL_MS && (!p?.current || now - started.getTime() > STALL_MS)) out.problem = 'Nothing new for 10 minutes. A slow website may be holding it up; it moves on by itself after a time-out.';
    }
    if (job.status === 'failed' && now - (ended?.getTime() || 0) > SHOW_DONE_MS) out.show = false;
  }
  if (othersActive) {
    out.companies = others.map((o) => ({ id: o.company_id, name: o.name, status: o.status }));
    if (!out.job) out.feed = await feedSince(new Date(now - 30 * 60_000), 10);
  }
  if (!out.active && out.summary) {
    const { rows } = await emailList();
    out.reviewCount = queueOrder(rows).length;
  }
  return out;
}

export function mountLive(app, { wrap }) {
  app.get('/api/run/live', wrap(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json(await runLive({ brief: req.query.brief === '1' }));
  }));
}
