// Worker process: a scheduler that enqueues the daily run (default 09:00 Asia/Kolkata) and a loop that
// executes queued jobs. Safe to run more than one copy: jobs are claimed with SKIP LOCKED and the daily
// job has a per-day dedupe key.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from '../config.js';
import { pool, query } from '../db/pool.js';
import { migrate } from '../db/migrate.js';
import { getSettings } from '../lib/store.js';
import { log } from '../lib/log.js';
import { enqueue, claim, complete, fail } from '../jobs/queue.js';
import { handlers } from '../jobs/handlers.js';

process.env.SERVICE_NAME ||= 'worker';
const HEARTBEAT = path.join(os.tmpdir(), 'outreach-worker-heartbeat');

// Local date and time in the configured zone, e.g. { date: '2026-12-17', time: '09:00', hour: 9 }
export function zonedNow(tz, now = new Date()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(now).map((p) => [p.type, p.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}`, hour: Number(parts.hour) };
}

// Enqueues today's run once the configured time has passed (catches up if the worker was down at 09:00).
export async function scheduleTick(now = new Date()) {
  const settings = await getSettings();
  const z = zonedNow(config.tz, now);
  const out = {};
  if (z.time >= settings.scheduleTime) out.daily = await enqueue('daily_run', {}, { dedupeKey: `daily:${z.date}`, maxAttempts: 2 });
  // Gmail status is cheap (read-only, no LLM): check every 2 hours so "Sent" and "Replied" stay fresh.
  out.sync = await enqueue('sync_gmail', {}, { dedupeKey: `sync:${z.date}:${Math.floor(z.hour / 2)}` });
  return out;
}

export async function runOneJob() {
  const job = await claim();
  if (!job) return null;
  const fn = handlers[job.type];
  try {
    if (!fn) throw new Error(`Unknown job type ${job.type}`);
    const result = await fn(job.payload || {});
    await complete(job.id, result);
    log.info('job done', { id: job.id, type: job.type });
  } catch (err) {
    const retry = await fail(job, err);
    log.error('job failed', { id: job.id, type: job.type, error: err.message, retry });
  }
  return job;
}

async function main() {
  await migrate();
  log.info('worker started', { mock: config.mockMode, tz: config.tz });
  let stopping = false;
  const stop = () => { stopping = true; };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
  // Heartbeat file for the container healthcheck (the worker serves no HTTP).
  const beat = () => {
    try { fs.writeFileSync(HEARTBEAT, String(Date.now())); } catch {}
    // Also in Postgres, so the dashboard can tell whether queued work will actually run.
    query(`INSERT INTO heartbeats(name, seen_at, detail) VALUES ('worker', now(), $1)
           ON CONFLICT (name) DO UPDATE SET seen_at=now(), detail=EXCLUDED.detail`, [{ pid: process.pid, mock: config.mockMode }]).catch(() => {});
  };
  beat();
  const beatTimer = setInterval(beat, 10_000);
  let lastTick = 0;
  while (!stopping) {
    try {
      if (Date.now() - lastTick > 30_000) { await scheduleTick(); lastTick = Date.now(); }
      const job = await runOneJob();
      if (!job) await new Promise((r) => setTimeout(r, 3000));
    } catch (err) {
      log.error('worker loop error', { error: err.message });
      await new Promise((r) => setTimeout(r, 5000));
    }
  }
  clearInterval(beatTimer);
  await pool.end();
  log.info('worker stopped');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => { log.error('worker crashed', { error: e.message }); process.exit(1); });
}
