// Fixes from the 19 Dec walk-through: plain activity words for every event, plain settings messages,
// a clear answer when editing an email that is already a Gmail draft, and sign-in that returns you to your page.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createApp } from '../src/server/app.js';
import { resetDb, useMocks, closeDb, query } from './helpers.js';
import { timeline } from '../src/lib/status.js';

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

const call = (method, p, body, { auth = true } = {}) => fetch(`${base}${p}`, {
  method, redirect: 'manual',
  headers: { ...(auth ? { cookie } : {}), 'x-requested-with': 'fetch', ...(body ? { 'content-type': 'application/json' } : {}) },
  body: body ? JSON.stringify(body) : undefined,
});

function eventKinds(dir) {
  const kinds = new Set();
  for (const f of fs.readdirSync(dir, { recursive: true })) {
    if (!String(f).endsWith('.js')) continue;
    const src = fs.readFileSync(path.join(dir, String(f)), 'utf8');
    for (const m of src.matchAll(/logEvent\([^,]+, '([a-z_]+)'/g)) kinds.add(m[1]);
  }
  return [...kinds];
}

test('every event the app records has a plain-words label (no raw event names in Activity or the timeline)', () => {
  const internal = new Set(['research_notes']);
  const missing = [];
  for (const kind of eventKinds('src')) {
    if (internal.has(kind)) continue;
    const [item] = timeline([{ kind, detail: { stage: 'researched', score: 70, pass: true }, created_at: new Date() }]);
    if (!item || /_/.test(item.label || '_') || !/^[A-Z]/.test(item.label)) missing.push(kind);
  }
  assert.deepEqual(missing, []);
  assert.deepEqual(timeline([{ kind: 'icp', detail: { score: 52, pass: false }, created_at: new Date() }]).map((x) => [x.label, x.detail]), [['Fit check', 'fit score 52 of 100, not a fit']]);
});

test('Settings refuses bad values with plain messages that name the field', async () => {
  const cases = [
    [{ sendCapPerDay: 30 }, /^Your daily limit can be at most 25 emails a day$/],
    [{ dailyLimit: 99 }, /^Companies per day must be a whole number from 0 to 50$/],
    [{ scheduleTime: '25:00' }, /^Daily run time must look like 09:00/],
    [{ icpThreshold: 150 }, /^Research only at or above must be a whole number from 0 to 100$/],
    [{ dailyBudgetUsd: -1 }, /^Budgets must be a number between \$0 and \$1000$/],
    [{ followupDays: 1 }, /^Follow up after must be a whole number of days from 2 to 30$/],
    [{ targetRoles: '' }, /^Target roles cannot be empty/],
  ];
  for (const [body, re] of cases) {
    const r = await call('PUT', '/api/settings', body);
    assert.equal(r.status, 400, JSON.stringify(body));
    assert.match((await r.json()).error, re);
  }
  const ok = await call('PUT', '/api/settings', { scheduleTime: '09:00' });
  assert.equal(ok.status, 200);
});

test('editing an email that is already a Gmail draft gets a clear 409, a sent one cannot be edited, an unsent one saves', async () => {
  const { rows: [c] } = await query(`INSERT INTO companies(name, domain, stage) VALUES ('Draftco', 'draftco.example', 'drafted') RETURNING id`);
  const { rows: [c2] } = await query(`INSERT INTO companies(name, domain, stage) VALUES ('Readyco', 'readyco.example', 'email_ready') RETURNING id`);
  const ins = (status) => query(`INSERT INTO emails(company_id, kind, to_email, subject, body, status) VALUES ($1, 'initial', 'jobs@draftco.example', 'Hello', 'Hi there,\n\nBody.', $2) RETURNING id`, [status === 'ready' ? c2.id : c.id, status]);
  const { rows: [drafted] } = await ins('drafted');
  let r = await call('PUT', `/api/emails/${drafted.id}`, { subject: 'New', body: 'New body' });
  assert.equal(r.status, 409);
  assert.match((await r.json()).error, /already a draft in your Gmail\. Edit it there/);
  await query(`UPDATE emails SET status='sent', sent_at=now() WHERE id=$1`, [drafted.id]);
  r = await call('PUT', `/api/emails/${drafted.id}`, { subject: 'New', body: 'New body' });
  assert.equal(r.status, 409);
  assert.match((await r.json()).error, /already sent/);
  const { rows: [ready] } = await ins('ready');
  r = await call('PUT', `/api/emails/${ready.id}`, { subject: 'New', body: 'New body' });
  assert.equal(r.status, 200);
  r = await call('PUT', `/api/emails/${ready.id}`, { subject: '', body: '' });
  assert.equal(r.status, 400);
  r = await call('PUT', '/api/emails/999999', { subject: 'x', body: 'y' });
  assert.equal(r.status, 404);
});

test('a page opened without a session goes to sign-in and remembers where you were; wrong password is a plain 401', async () => {
  const page = await call('GET', '/review', null, { auth: false });
  assert.equal(page.status, 302);
  assert.equal(page.headers.get('location'), '/login?next=%2Freview');
  const off = await call('GET', '/company/5', null, { auth: false });
  assert.equal(off.headers.get('location'), '/login?next=%2Fcompany%2F5');
  const api = await call('GET', '/api/home', null, { auth: false });
  assert.equal(api.status, 401);
  const bad = await call('POST', '/api/login', { password: 'nope' }, { auth: false });
  assert.equal(bad.status, 401);
});
