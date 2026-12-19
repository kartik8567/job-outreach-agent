// Postgres job queue. Workers claim jobs with FOR UPDATE SKIP LOCKED, so two workers never take the same job.
import { query } from '../db/pool.js';

export async function enqueue(type, payload = {}, { dedupeKey = null, runAt = new Date(), maxAttempts = 3 } = {}) {
  const { rows } = await query(
    `INSERT INTO jobs(type, payload, dedupe_key, run_at, max_attempts) VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT (dedupe_key) DO NOTHING RETURNING id`,
    [type, payload, dedupeKey, runAt, maxAttempts],
  );
  return rows[0]?.id || null;
}

// types: only claim jobs of these types (the worker's send lane takes only send_email jobs, so a Send Kartik
// pressed never waits behind a long pipeline run).
export async function claim({ types = null } = {}) {
  const { rows } = await query(
    `UPDATE jobs SET status='running', locked_at=now(), attempts=attempts+1
     WHERE id = (
       SELECT id FROM jobs
       WHERE ((status='queued' AND run_at <= now())
          OR (status='running' AND locked_at < now() - interval '3 minutes'))
         AND ($1::text[] IS NULL OR type = ANY($1::text[]))
       ORDER BY run_at, id
       FOR UPDATE SKIP LOCKED
       LIMIT 1)
     RETURNING *`,
    [types],
  );
  return rows[0] || null;
}

export async function complete(id, result) {
  await query(`UPDATE jobs SET status='done', result=$2, finished_at=now(), last_error=NULL WHERE id=$1`, [id, result ?? null]);
}

export async function fail(job, err) {
  const retry = job.attempts < job.max_attempts;
  await query(
    `UPDATE jobs SET status=$2, last_error=$3, run_at = now() + ($4 || ' seconds')::interval, finished_at = CASE WHEN $2='failed' THEN now() END
     WHERE id=$1`,
    [job.id, retry ? 'queued' : 'failed', String(err.message || err).slice(0, 1000), String(60 * 2 ** job.attempts)],
  );
  return retry;
}

export async function recentJobs(limit = 20) {
  const { rows } = await query('SELECT id, type, status, attempts, last_error, result, created_at, finished_at FROM jobs ORDER BY id DESC LIMIT $1', [limit]);
  return rows;
}
