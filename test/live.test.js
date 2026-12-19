// Today's live run panel, plain-word feed, one run at a time, the send lane and junk company names.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/server/app.js';
import { resetDb, useMocks, closeDb, query } from './helpers.js';
import { runPipeline } from '../src/pipeline/run.js';
import { progressReporter, summaryLine } from '../src/pipeline/progress.js';
import { feedSentence, shortReason } from '../src/lib/feed.js';
import { isJunkCompanyName } from '../src/lib/names.js';
import { parseAlertHtml } from '../src/sources/alerts.js';
import { parseFundingHeadlines } from '../src/sources/funding.js';
import { upsertCompany, cleanJunkNames } from '../src/pipeline/discover.js';
import { upsertUnverifiedCompany } from '../src/pipeline/domains.js';
import { runLive } from '../src/server/live.js';
import { enqueue, claim } from '../src/jobs/queue.js';
import { displayStatus } from '../src/lib/status.js';

let server;
let base;
let cookie = '';
before(async () => {
  await resetDb();
  useMocks();
  server = createApp().listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  const ok = await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-requested-with': 'fetch' }, body: JSON.stringify({ password: 'test-password' }) });
  cookie = ok.headers.get('set-cookie').split(';')[0];
});
after(async () => { server.close(); await closeDb(); });

const call = (method, path, body) => fetch(`${base}${path}`, {
  method, redirect: 'manual',
  headers: { cookie, 'x-requested-with': 'fetch', ...(body ? { 'content-type': 'application/json' } : {}) },
  body: body ? JSON.stringify(body) : undefined,
});
const beat = (ago = 0) => query(`INSERT INTO heartbeats(name, seen_at, detail) VALUES ('worker', now() - make_interval(secs => $1), '{}')
  ON CONFLICT (name) DO UPDATE SET seen_at = EXCLUDED.seen_at`, [ago]);

test('feed sentences are plain words; reasons are one short line', () => {
  assert.equal(feedSentence({ kind: 'icp', name: 'Soket AI', detail: { pass: true, score: 78 } }).text, 'Soket AI looks like a good fit (score 78), it will be researched');
  assert.equal(feedSentence({ kind: 'icp', name: 'Bucketlistt', detail: { pass: false, score: 40, skip: 'Looks like not a software business (travel)' } }).text, 'Not a fit: Bucketlistt (not a software business (travel))');
  assert.equal(feedSentence({ kind: 'stage', name: 'Vouch', detail: { stage: 'email_ready' } }).text, 'Wrote an email to Vouch, ready for you');
  assert.equal(feedSentence({ kind: 'stage', name: 'Vouch', detail: { stage: 'no_contact' } }).text, 'No email address found for Vouch');
  assert.match(feedSentence({ kind: 'error', name: 'Acme', detail: { error: '429 rate limit' } }).text, /^Problem with Acme: Anthropic is rate limiting/);
  assert.equal(feedSentence({ kind: 'research_notes', name: 'Acme', detail: {} }), null, 'internal notes are left out');
  assert.equal(feedSentence({ kind: 'stage', name: 'Acme', detail: { stage: 'skipped', by: 'icp' } }), null, 'the icp event already said why');
  assert.equal(shortReason('ICP score 43 is below 65 (weakest: builds software 0/20, hires engineers 4/20)'), 'fit score 43 of 100, needs 65');
  assert.equal(shortReason('Looks like not a software business (model check: Sells gold, silver and diamond jewellery as a consumer retail brand.)'), 'not a software business');
  assert.match(summaryLine({ emailsReady: 3, notFit: 12, noEmail: 2, found: 5 }, 4 * 60000), /^Done in 4 min: 3 emails ready for you, 12 not a fit, 2 with no email address\. Found 5 new companies\.$/);
  assert.match(summaryLine({ emailsReady: 0 }, 1000), /^Done in 1 s: no new emails\.$/);
});

test('plain status words: not a fit with the reason, already emailed, waiting to be checked, no email address', () => {
  assert.equal(displayStatus({ stage: 'found' }).label, 'Waiting to be checked');
  assert.equal(displayStatus({ stage: 'no_contact' }).label, 'No email address found');
  assert.equal(displayStatus({ stage: 'drafted' }).label, 'Draft saved in Gmail');
  assert.equal(displayStatus({ stage: 'domain_unverified' }).label, 'Couldn\'t find a website');
  const icp = displayStatus({ stage: 'skipped', skipped_by_icp: true, icp_skip_reason: 'ICP score 40 is below 65 (weakest: x)' });
  assert.deepEqual([icp.label, icp.detail], ['Not a fit', 'fit score 40 of 100, needs 65']);
  assert.equal(displayStatus({ stage: 'skipped', skip_by: 'duplicate check', skip_reason: 'Already emailed X' }).label, 'Already emailed');
  assert.equal(displayStatus({ stage: 'skipped' }).detail, 'You marked it as not a fit');
});

test('a run records live progress: four steps with counts, the company being worked on, then a summary', async () => {
  const jobId = await enqueue('pipeline', { limit: 3 });
  await query(`UPDATE jobs SET status='running', locked_at=now() WHERE id=$1`, [jobId]);
  await beat();
  const seen = [];
  const p = progressReporter(jobId);
  const orig = p.current;
  p.current = (c) => { if (c?.name) seen.push(`${c.doing}: ${c.name}`); return orig(c); };
  const report = await runPipeline({ limit: 3, progress: p });
  await p.flush();
  const { rows: [j] } = await query('SELECT progress FROM jobs WHERE id=$1', [jobId]);
  assert.equal(j.progress.step, 'done');
  for (const k of ['discover', 'icp', 'research', 'write']) assert.equal(j.progress.steps[k].state, 'done', k);
  assert.ok(j.progress.steps.discover.found > 0, 'new companies counted');
  assert.ok(j.progress.steps.icp.total > 0 && j.progress.steps.icp.done === j.progress.steps.icp.total);
  assert.equal(j.progress.steps.research.total, report.processed.length);
  assert.equal(j.progress.steps.research.done, report.processed.length);
  assert.equal(j.progress.summary.emailsReady, report.processed.filter((x) => x.stage === 'email_ready').length);
  assert.ok(seen.some((s) => /^Checking if it fits you: /.test(s)) && seen.some((s) => /^Researching: /.test(s)), 'the current company is shown');
  await query(`UPDATE jobs SET status='done', finished_at=now(), result=$2 WHERE id=$1`, [jobId, JSON.stringify(report)]);

  const live = await runLive();
  assert.equal(live.active, false);
  assert.equal(live.show, true, 'a finished run stays on Today for a while');
  assert.deepEqual(live.steps.map((s) => s.label), ['Finding new companies', 'Checking which ones fit you', 'Researching', 'Writing emails']);
  assert.ok(live.steps.every((s) => s.state === 'done'));
  assert.match(live.summary.line, /^Done in \d+ (s|min): /);
  assert.ok(live.feed.length > 0 && live.feed.length <= 10);
  assert.ok(live.feed.every((f) => /^(Found|Not a fit|Wrote|Researched|No email|Tailored|.+ looks like a good fit|Problem)/.test(f.text)), JSON.stringify(live.feed.map((f) => f.text)));
  const all = await (await import('../src/server/live.js')).feedSince(new Date(0), 200);
  assert.ok(all.some((f) => /^Found .+ (through a job post|in funding news)/.test(f.text)));
  assert.equal(typeof live.reviewCount, 'number');
  assert.ok(!JSON.stringify(live).includes('research_notes'));
});

test('Run now shows the panel at once; a second press shows the same run; worker down is said in plain words', async () => {
  await query(`UPDATE jobs SET status='done', finished_at=now() WHERE status IN ('queued','running')`);
  await beat(600); // worker last seen 10 minutes ago
  const r1 = await (await call('POST', '/api/run', { type: 'pipeline', limit: 2 })).json();
  assert.ok(r1.job);
  const r2 = await (await call('POST', '/api/run', { type: 'pipeline', limit: 2 })).json();
  assert.deepEqual([r2.job, r2.already], [r1.job, true], 'one run at a time');
  const live = await (await call('GET', '/api/run/live')).json();
  assert.equal(live.active, true);
  assert.equal(live.job.status, 'queued');
  assert.match(live.problem, /worker is not running/);
  const brief = await (await call('GET', '/api/run/live?brief=1')).json();
  assert.deepEqual(Object.keys(brief).sort(), ['active', 'label', 'worker']);
  assert.equal(brief.label, 'Run waiting for the worker');
  await beat();
  assert.equal((await runLive({ brief: true })).label, 'Starting the run');
  await query(`UPDATE jobs SET status='failed', finished_at=now(), last_error='429 rate limit' WHERE id=$1`, [r1.job]);
  const failed = await runLive();
  assert.match(failed.problem, /^The run stopped: Anthropic is rate limiting/);
});

test('send lane: a queued Send is claimed even while a pipeline job waits in front of it', async () => {
  await query('DELETE FROM jobs');
  await enqueue('pipeline', {}, { runAt: new Date(Date.now() - 60_000) });
  const sendJob = await enqueue('send_email', { emailId: 999 });
  const got = await claim({ types: ['send_email'] });
  assert.equal(got.id, sendJob);
  assert.equal(await claim({ types: ['send_email'] }), null);
  assert.equal((await claim()).type, 'pipeline');
});

test('junk names: job-alert buttons, counts and headline fragments are never companies', async () => {
  for (const n of ['Edit alert', '1 connection', '12 connections', 'View jobs', 'To', 'Set To', 'EV', '3 school alumni', 'Jobs similar to Backend Developer at Acme']) assert.ok(isJunkCompanyName(n), n);
  for (const n of ['TBX', 'Plane', 'Soket AI', 'Sugar.fit', 'Starloom AI', 'So/Facet']) assert.ok(!isJunkCompanyName(n), n);
  assert.deepEqual(parseFundingHeadlines('Blume Ventures To Close Fifth Fund At ₹2,400 Cr To Back Deeptech, AI Startups'), []);
  assert.equal(parseFundingHeadlines('Unmannd raises ₹47.65 Cr seed led by Accel')[0].company, 'Unmannd');
  // A LinkedIn alert where the line after the title is "1 connection" or the footer link is "Edit alert".
  const html = `<table><tr><td><a href="https://www.linkedin.com/comm/jobs/view/111/">Backend Developer</a></td></tr>
    <tr><td>1 connection</td></tr><tr><td>Acme Labs · Noida, Uttar Pradesh, India</td></tr>
    <tr><td><a href="https://www.linkedin.com/comm/jobs/view/222/">Software Engineer</a></td></tr><tr><td>Edit alert</td></tr></table>`;
  const jobs = parseAlertHtml(html, { platform: 'linkedin' });
  assert.deepEqual(jobs.map((j) => j.company), ['Acme Labs']);
  await assert.rejects(upsertCompany({ name: 'Edit alert', domain: 'edit-alert.example', source: 'alert:linkedin' }), /not a company name/);
  await assert.rejects(upsertUnverifiedCompany({ name: '1 connection', source: 'alert:linkedin' }), /not a company name/);
});

test('cleanup: existing junk rows are skipped with a reason (never deleted); a company with an email is left alone', async () => {
  const add = async (name, stage) => (await query(`INSERT INTO companies(name, domain, source, stage) VALUES ($1, NULL, 'alert:linkedin', $2) RETURNING id`, [name, stage])).rows[0].id;
  const a = await add('Edit alert', 'domain_unverified');
  const b = await add('To', 'domain_unverified');
  const c = (await query(`INSERT INTO companies(name, domain, source, stage) VALUES ('View jobs', 'viewjobs.example', 'alert:linkedin', 'email_ready') RETURNING id`)).rows[0].id;
  await query(`INSERT INTO emails(company_id, kind, to_email, subject, body, status) VALUES ($1, 'initial', 'a@viewjobs.example', 's', 'b', 'ready')`, [c]);
  const dry = await cleanJunkNames({ dryRun: true });
  assert.deepEqual(dry.skipped.map((x) => x.id).sort(), [a, b].sort());
  assert.equal((await query('SELECT stage FROM companies WHERE id=$1', [a])).rows[0].stage, 'domain_unverified', 'dry run changes nothing');
  const out = await cleanJunkNames();
  assert.deepEqual(out.keptWithEmail.map((x) => x.id), [c]);
  const { rows } = await query(`SELECT c.id, c.stage, e.detail FROM companies c JOIN events e ON e.company_id=c.id AND e.kind='stage' WHERE c.id = ANY($1::bigint[])`, [[a, b]]);
  assert.equal(rows.length, 2);
  assert.ok(rows.every((r) => r.stage === 'skipped' && r.detail.by === 'name cleanup' && /is not a company name/.test(r.detail.reason)));
  assert.equal((await query('SELECT count(*)::int AS n FROM companies WHERE id = ANY($1::bigint[])', [[a, b, c]])).rows[0].n, 3);
});

test('Today: the board page is served and the home payload carries replies, emails and plain in-progress groups', async () => {
  const page = await call('GET', '/board');
  assert.equal(page.status, 200);
  const h = await (await call('GET', '/api/home')).json();
  assert.ok(h.inProgress.notFit.length >= 2);
  assert.ok(h.inProgress.notFit.every((x) => x.label && x.detail));
  assert.ok(!h.needs.some((n) => n.kind === 'website'), 'websites are not a to-do');
});
