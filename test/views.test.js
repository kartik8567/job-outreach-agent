// Home queue, statuses, activity, retry and resume routes.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/server/app.js';
import { displayStatus, plainError, timeline } from '../src/lib/status.js';
import { nextRunAt, needsYou } from '../src/server/views.js';
import { findChromium } from '../src/resume/pdf.js';
import { resetDb, useMocks, closeDb, query, companyId } from './helpers.js';
import { discover } from '../src/pipeline/discover.js';
import { processCompany } from '../src/pipeline/run.js';
import { autoDraftReady } from '../src/pipeline/drafts.js';

let server;
let base;
let cookie = '';
before(async () => {
  await resetDb();
  useMocks();
  await discover();
  for (const d of ['ledgerly.example', 'tiffinbox.example', 'kiranacloud.example']) await processCompany(await companyId(d));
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

test('statuses use plain words, a tone and an icon', () => {
  const now = Date.parse('2026-12-17T10:00:00Z');
  assert.equal(displayStatus({ stage: 'found' }).label, 'Waiting to be checked');
  assert.equal(displayStatus({ stage: 'found', busy: true }).label, 'Researching');
  assert.equal(displayStatus({ stage: 'contact_found', busy: true }).label, 'Writing email');
  assert.equal(displayStatus({ stage: 'email_ready' }).label, 'Ready for review');
  const check = displayStatus({ stage: 'email_ready', needs_review: true, checker_passed: false, contact_kind: 'seen_in_search' });
  assert.equal(check.label, 'Needs your check');
  assert.match(check.detail, /fact checker.*search result/);
  assert.equal(displayStatus({ stage: 'sent', sent_at: '2026-12-14T10:00:00Z' }, { now }).label, 'Waiting for reply (3 days)');
  assert.equal(displayStatus({ stage: 'sent', followup_status: 'ready' }).label, 'Follow-up ready');
  const err = displayStatus({ stage: 'found', attempts: 1, last_error: 'Anthropic API error 401: invalid x-api-key' });
  assert.equal(err.label, 'Error');
  assert.equal(err.retry, true);
  assert.match(err.detail, /key was rejected/);
  for (const s of ['domain_unverified', 'researched', 'no_contact', 'drafted', 'replied', 'interview', 'rejected', 'skipped', 'suppressed']) {
    const st = displayStatus({ stage: s });
    assert.ok(st.label && st.tone && st.icon, s);
  }
  assert.match(plainError('research_structure: output hit max_tokens'), /cut off/);
  const tl = timeline([{ kind: 'discovered', detail: { source: 'ats:lever' }, created_at: '2026-12-01' }, { kind: 'stage', detail: { stage: 'researched' }, created_at: '2026-12-02' }]);
  assert.deepEqual(tl.map((t) => t.label), ['Found', 'Researched']);
});

test('next run time is today before the scheduled time, tomorrow after a finished run', () => {
  const now = Date.parse('2026-12-17T02:00:00Z'); // 07:30 IST
  assert.equal(nextRunAt({ scheduleTime: '09:00', tz: 'Asia/Kolkata', now }), '2026-12-17T03:30:00.000Z');
  assert.equal(nextRunAt({ scheduleTime: '09:00', tz: 'Asia/Kolkata', now, ranToday: true }), '2026-12-18T03:30:00.000Z');
});

test('needs-you puts replies and checks before errors; a missing website is not a to-do', () => {
  const items = needsYou([
    { id: 1, name: 'A', status: { key: 'needs_website' } },
    { id: 2, name: 'B', status: { key: 'error', detail: 'x' } },
    { id: 3, name: 'C', status: { key: 'ready' } },
    { id: 4, name: 'D', status: { key: 'replied' } },
    { id: 5, name: 'E', status: { key: 'queued' } },
  ]);
  assert.deepEqual(items.map((i) => i.companyId), [4, 3, 2]);
  assert.equal(items.find((i) => i.kind === 'error').action.api, '/api/companies/2/retry');
});

test('home returns the run status, spend vs budget, the needs-you queue and the board', async () => {
  const r = await call('GET', '/api/home');
  assert.equal(r.status, 200);
  const h = await r.json();
  assert.equal(h.key.mock, true);
  assert.equal(h.gmail.connected, true);
  assert.equal(typeof h.worker.alive, 'boolean');
  assert.ok(h.run.nextRunAt);
  assert.equal(h.run.dailyLimit, 25);
  assert.ok(h.spend.todayUsd > 0);
  assert.equal(h.spend.monthlyBudgetUsd, 9);
  assert.ok(h.needs.some((n) => n.kind === 'review' || n.kind === 'check'));
  assert.ok(h.columns.find((c) => c.key === 'ready').items.every((i) => i.status && i.status.label));
  assert.ok(JSON.stringify(h).indexOf('sk-ant') === -1);
  // Today's plain "In progress" groups: every company not yet emailed is in one group.
  for (const k of ['working', 'waiting', 'researched', 'writing', 'website', 'noEmail', 'notFit']) assert.ok(Array.isArray(h.inProgress[k]), k);
  assert.ok(Array.isArray(h.emails) && Array.isArray(h.replies));
});

test('activity groups what happened and what it cost by day', async () => {
  const a = await (await call('GET', '/api/activity?days=7')).json();
  assert.equal(a.days.length, 1);
  assert.ok(a.days[0].usd > 0);
  assert.ok(a.days[0].items.some((i) => i.label === 'Found'));
  assert.ok(a.days[0].companies >= 3);
});

test('company status and timeline endpoints', async () => {
  const id = await companyId('ledgerly.example');
  const s = await (await call('GET', `/api/companies/${id}/status`)).json();
  assert.ok(['Ready for review', 'Needs your check'].includes(s.status.label));
  const t = await (await call('GET', `/api/companies/${id}/timeline`)).json();
  assert.ok(t.items.length >= 3);
});

test('retry clears the error and runs the company (in the app when no worker is running)', async () => {
  const id = await companyId('byteforge.example');
  await query(`UPDATE companies SET attempts=3, last_error='timeout' WHERE id=$1`, [id]);
  const r = await (await call('POST', `/api/companies/${id}/retry`)).json();
  assert.equal(r.via, 'app');
  for (let i = 0; i < 50; i++) {
    const { rows: [c] } = await query('SELECT stage FROM companies WHERE id=$1', [id]);
    if (c.stage !== 'found') break;
    await new Promise((res) => setTimeout(res, 100));
  }
  const { rows: [c] } = await query('SELECT stage, last_error FROM companies WHERE id=$1', [id]);
  assert.notEqual(c.stage, 'found');
});

test('resume routes: info, preview, PDF and switching to the base', { skip: !findChromium() && 'no Chromium' }, async () => {
  const id = await companyId('tiffinbox.example');
  const info = await (await call('GET', `/api/companies/${id}/resume`)).json();
  assert.equal(info.available, true);
  assert.equal(info.using, 'tailored');
  assert.ok(info.row.changes.length > 0);
  assert.equal(info.row.validation.ok, true);
  const prev = await call('GET', `/api/companies/${id}/resume/preview`);
  assert.equal(prev.status, 200);
  assert.match(prev.headers.get('content-security-policy'), /style-src 'unsafe-inline'/);
  assert.match(await prev.text(), /<h2>Skills<\/h2>/);
  const pdf = await call('GET', `/api/companies/${id}/resume.pdf`);
  assert.equal(pdf.headers.get('content-type'), 'application/pdf');
  assert.equal(pdf.headers.get('x-resume-kind'), 'tailored');
  assert.equal((await call('POST', `/api/companies/${id}/resume`, { use_tailored: 'nope' })).status, 400);
  await call('POST', `/api/companies/${id}/resume`, { use_tailored: false });
  assert.equal((await call('GET', `/api/companies/${id}/resume.pdf`)).headers.get('x-resume-kind'), 'base');
  await call('POST', `/api/companies/${id}/resume`, { use_tailored: true });
  const drafted = await autoDraftReady();
  assert.ok(drafted.drafted >= 0);
});

test('settings accept the tailoring switch and budgets, and reject bad budgets', async () => {
  const ok = await call('PUT', '/api/settings', { tailorResume: false, dailyBudgetUsd: 0.5, monthlyBudgetUsd: 9 });
  assert.equal(ok.status, 200);
  const s = (await ok.json()).settings;
  assert.equal(s.tailorResume, false);
  assert.equal(s.dailyBudgetUsd, 0.5);
  assert.equal((await call('PUT', '/api/settings', { dailyBudgetUsd: -1 })).status, 400);
  await call('PUT', '/api/settings', { tailorResume: true });
});

test('new pages need a session and are served', async () => {
  assert.equal((await fetch(`${base}/activity`, { redirect: 'manual' })).status, 302);
  assert.equal((await call('GET', '/activity')).status, 200);
});

test('the review screen gets the same writing rules and the signature the server uses', async () => {
  const js = await fetch(`${base}/assets/rules.js`);
  assert.equal(js.status, 200);
  assert.match(js.headers.get('content-type'), /javascript/);
  const src = await js.text();
  assert.match(src, /export function checkRules/);
  assert.doesNotMatch(src, /^import /m, 'rules.js must stay import-free to run in the browser');
  const id = await companyId('ledgerly.example');
  const c = await (await call('GET', `/api/companies/${id}`)).json();
  assert.match(c.signature, /github\.com\/kartik8567/);
  assert.doesNotMatch(c.signature, /linkedin/, 'one link only in the signature');
  for (const page of ['home', 'company', 'settings', 'activity', 'app', 'login']) {
    assert.equal((await fetch(`${base}/assets/${page}.js`)).status, 200, page);
  }
});
