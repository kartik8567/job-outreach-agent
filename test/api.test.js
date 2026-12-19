// HTTP API: login, CSRF header, board, settings presets; job queue SKIP LOCKED; scheduler dedupe.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createApp, oauthFailureReason } from '../src/server/app.js';
import { enqueue, claim } from '../src/jobs/queue.js';
import { scheduleTick, zonedNow } from '../src/worker/index.js';
import { saveSettings } from '../src/lib/store.js';
import { resetDb, useMocks, closeDb, query } from './helpers.js';
import { discover } from '../src/pipeline/discover.js';
import { processCompany } from '../src/pipeline/run.js';

let server;
let base;
let cookie = '';
before(async () => {
  await resetDb();
  useMocks();
  await discover();
  server = createApp().listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { server.close(); await closeDb(); });

const call = (method, path, body, headers = {}) => fetch(`${base}${path}`, {
  method, redirect: 'manual',
  headers: { cookie, ...(body ? { 'content-type': 'application/json' } : {}), ...headers },
  body: body ? JSON.stringify(body) : undefined,
});

test('pages and API need a session; wrong password is refused', async () => {
  assert.equal((await call('GET', '/')).status, 302);
  assert.equal((await call('GET', '/api/board')).status, 401);
  assert.equal((await call('POST', '/api/login', { password: 'nope' })).status, 401);
  const ok = await call('POST', '/api/login', { password: 'test-password' });
  assert.equal(ok.status, 200);
  cookie = ok.headers.get('set-cookie').split(';')[0];
  assert.match(ok.headers.get('set-cookie'), /HttpOnly; SameSite=Strict/);
  assert.equal((await call('GET', '/')).status, 200);
});

test('board groups companies into the pipeline columns and reports cost', async () => {
  const r = await call('GET', '/api/board');
  assert.equal(r.status, 200);
  const b = await r.json();
  assert.equal(b.mode, 'mock');
  assert.deepEqual(b.columns.map((c) => c.title), ['Waiting to be checked', 'Researched', 'Email address', 'Email written', 'Draft saved in Gmail', 'Sent', 'Replied']);
  assert.ok(b.columns[0].items.length >= 5);
  assert.ok('total_usd' in b.costs);
});

test('state-changing calls need the x-requested-with header', async () => {
  const id = (await query(`SELECT id FROM companies WHERE domain='byteforge.example'`)).rows[0].id;
  assert.equal((await call('POST', `/api/companies/${id}/skip`)).status, 403);
  assert.equal((await call('POST', `/api/companies/${id}/skip`, null, { 'x-requested-with': 'fetch' })).status, 200);
  assert.equal((await query('SELECT stage FROM companies WHERE id=$1', [id])).rows[0].stage, 'skipped');
});

test('company page data, edit + regenerate email, draft, outcome', async () => {
  const id = (await query(`SELECT id FROM companies WHERE domain='ledgerly.example'`)).rows[0].id;
  await processCompany(id);
  const h = { 'x-requested-with': 'fetch' };
  const c = await (await call('GET', `/api/companies/${id}`)).json();
  assert.ok(c.research.brief.recent.length);
  assert.ok(c.cost_usd > 0, 'mock usage is recorded per company');
  const e = c.emails[0];
  const edited = await call('PUT', `/api/emails/${e.id}`, { subject: e.subject, body: e.body.replace('Thanks,', 'Thanks so much,') }, h);
  assert.equal(edited.status, 200);
  const regen = await call('POST', `/api/companies/${id}/regenerate`, null, h);
  assert.equal(regen.status, 200);
  assert.equal((await regen.json()).email.version, 2);
  const d = await (await call('POST', `/api/emails/${e.id}/draft`, null, h)).json();
  assert.equal(d.ok, true);
  const eml = await call('GET', `/api/emails/${e.id}/eml`);
  assert.equal(eml.headers.get('content-type').split(';')[0], 'message/rfc822');
  assert.equal((await call('POST', `/api/companies/${id}/outcome`, { outcome: 'interview' }, h)).status, 200);
  assert.equal((await call('POST', `/api/companies/${id}/outcome`, { outcome: 'hired!' }, h)).status, 400);
});

test('settings: defaults are all Haiku, 25 a day (10 funded) and free research; presets and validation', async () => {
  const s = await (await call('GET', '/api/settings')).json();
  assert.equal(s.settings.dailyLimit, 25);
  assert.equal(s.settings.fundedPerDay, 10);
  assert.deepEqual(Object.values(s.settings.models), Array(4).fill('claude-haiku-5-5'));
  const h = { 'x-requested-with': 'fetch' };
  const r = await call('PUT', '/api/settings', { preset: 'sonnet-writing' }, h);
  const saved = (await r.json()).settings;
  assert.equal(saved.models.writer, 'claude-sonnet-5-5');
  assert.equal(saved.models.research, 'claude-haiku-5-5');
  assert.equal((await call('PUT', '/api/settings', { dailyLimit: 500 }, h)).status, 400);
  await saveSettings({ preset: 'all-haiku' });
});

test('job queue: concurrent claims never take the same job (SKIP LOCKED)', async () => {
  await query('DELETE FROM jobs');
  for (let i = 0; i < 6; i++) await enqueue('discover', { i });
  const claimed = await Promise.all(Array.from({ length: 10 }, () => claim()));
  const ids = claimed.filter(Boolean).map((j) => j.id);
  assert.equal(ids.length, 6);
  assert.equal(new Set(ids).size, 6);
});

test('scheduler enqueues the daily run once per day, only after the configured time', async () => {
  await query('DELETE FROM jobs');
  const early = new Date('2026-12-17T02:00:00Z'); // 07:30 IST
  const late = new Date('2026-12-17T04:00:00Z'); // 09:30 IST
  assert.equal(zonedNow('Asia/Kolkata', late).time, '09:30');
  await scheduleTick(early);
  assert.equal((await query(`SELECT count(*)::int AS n FROM jobs WHERE type='daily_run'`)).rows[0].n, 0);
  await scheduleTick(late);
  await scheduleTick(late);
  assert.equal((await query(`SELECT count(*)::int AS n FROM jobs WHERE type='daily_run'`)).rows[0].n, 1);
});

test('a failed Gmail connect redirects to Settings with a reason, never a raw error page', async () => {
  const denied = await call('GET', '/oauth/google/callback?error=access_denied');
  assert.equal(denied.status, 302);
  assert.match(denied.headers.get('location'), /\/settings\?gmail=error&reason=denied#gmail$/);
  const stale = await call('GET', '/oauth/google/callback?code=abc&state=not-a-real-state');
  assert.equal(stale.status, 302);
  assert.match(stale.headers.get('location'), /\/settings\?gmail=error&reason=expired#gmail$/);
  assert.doesNotMatch(await stale.text(), /Server error|OAuth state/);
  const off = 'Gmail API error 403: Gmail API has not been used in project 123 before or it is disabled. Enable it by visiting ...';
  assert.equal(oauthFailureReason(off), 'api_disabled');
  assert.equal(oauthFailureReason('Scope not granted: x'), 'scopes');
  assert.equal(oauthFailureReason('something odd'), 'unknown');
});
