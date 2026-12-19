// Live progress of one pipeline run, kept on its jobs row (jobs.progress) so Today can show what is happening:
// the four steps with counts, the company being worked on and, at the end, a one-line summary.
import { query } from '../db/pool.js';
import { log } from '../lib/log.js';

export const STEPS = ['discover', 'icp', 'research', 'write'];

export function emptyProgress(now = new Date()) {
  return {
    startedAt: now.toISOString(),
    step: 'discover',
    current: null,
    steps: {
      discover: { state: 'waiting', found: 0 },
      icp: { state: 'waiting', total: 0, done: 0, fit: 0, notFit: 0 },
      research: { state: 'waiting', total: 0, done: 0 },
      write: { state: 'waiting', total: 0, done: 0 },
    },
    counts: { emailsReady: 0, notFit: 0, noEmail: 0, errors: 0, alreadyEmailed: 0 },
    summary: null,
  };
}

// A reporter that writes the progress to the job row. Without a job id (CLI, tests calling runPipeline directly) it
// only keeps the object in memory. A failed write never stops the run.
export function progressReporter(jobId = null) {
  const p = emptyProgress();
  let pending = Promise.resolve();
  const save = () => {
    if (!jobId) return pending;
    const snapshot = JSON.stringify(p);
    pending = pending.then(() => query('UPDATE jobs SET progress=$2 WHERE id=$1', [jobId, snapshot]))
      .catch((err) => log.warn('progress write failed', { jobId, error: err.message }));
    return pending;
  };
  return {
    data: p,
    step(name, patch = {}) {
      if (STEPS.includes(name)) {
        for (const k of STEPS.slice(0, STEPS.indexOf(name))) if (p.steps[k].state !== 'done') p.steps[k].state = 'done';
        p.steps[name] = { ...p.steps[name], state: 'running', ...patch };
      }
      p.step = name;
      return save();
    },
    update(name, patch = {}) {
      if (p.steps[name]) Object.assign(p.steps[name], patch);
      return save();
    },
    done(name, patch = {}) {
      if (p.steps[name]) Object.assign(p.steps[name], patch, { state: 'done' });
      return save();
    },
    current(c) { p.current = c ? { id: c.id, name: c.name, doing: c.doing || null } : null; return save(); },
    count(key, n = 1) { p.counts[key] = (p.counts[key] || 0) + n; },
    finish(extra = {}) {
      for (const k of STEPS) p.steps[k].state = 'done';
      p.step = 'done';
      p.current = null;
      p.finishedAt = new Date().toISOString();
      p.summary = { ...p.counts, found: p.steps.discover.found, ...extra };
      return save();
    },
    flush: () => pending,
  };
}

// "Done in 4 min: 3 emails ready for you, 12 not a fit, 2 with no email address"
export function summaryLine(summary, ms) {
  if (!summary) return null;
  const secs = Math.max(1, Math.round((ms || 0) / 1000));
  const took = secs < 60 ? `${secs} s` : `${Math.round(secs / 60)} min`;
  const parts = [];
  const n = (x, one, many) => `${x} ${x === 1 ? one : many}`;
  parts.push(summary.emailsReady ? n(summary.emailsReady, 'email ready for you', 'emails ready for you') : 'no new emails');
  if (summary.notFit) parts.push(`${summary.notFit} not a fit`);
  if (summary.noEmail) parts.push(`${summary.noEmail} with no email address`);
  if (summary.alreadyEmailed) parts.push(`${summary.alreadyEmailed} already emailed`);
  if (summary.errors) parts.push(n(summary.errors, 'problem', 'problems'));
  const found = summary.found ? ` Found ${n(summary.found, 'new company', 'new companies')}.` : '';
  return `Done in ${took}: ${parts.join(', ')}.${found}`;
}
