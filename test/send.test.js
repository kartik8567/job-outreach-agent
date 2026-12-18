// Sending from the dashboard (mock Gmail): one email per Send press, never on its own, with the warm-up cap,
// the gap between sends, the bounce pause, and a DB guard against double sends.
import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { discover } from '../src/pipeline/discover.js';
import { processCompany } from '../src/pipeline/run.js';
import { createGmailDraft } from '../src/pipeline/drafts.js';
import { syncGmail, prepareFollowups } from '../src/pipeline/tracker.js';
import {
  requestSend, performSend, cancelSend, markReviewed, sendStatus, warmupCap, effectiveCap, resumeSending,
} from '../src/pipeline/send.js';
import { handlers } from '../src/jobs/handlers.js';
import { claim } from '../src/jobs/queue.js';
import { isSuppressed, saveSettings } from '../src/lib/store.js';
import { createApp } from '../src/server/app.js';
import { resetDb, useMocks, closeDb, query, companyId, stageOf } from './helpers.js';

after(closeDb);
let mocks;
let id;
let emailId;
beforeEach(async () => {
  await resetDb();
  mocks = useMocks();
  await discover();
  id = await companyId('tiffinbox.example');
  assert.equal(await processCompany(id), 'email_ready');
  emailId = (await query(`SELECT id FROM emails WHERE company_id=$1 AND kind='initial'`, [id])).rows[0].id;
});

const email = async (eid = emailId) => (await query('SELECT * FROM emails WHERE id=$1', [eid])).rows[0];
const secondEmail = async () => {
  const other = await companyId('ledgerly.example');
  assert.equal(await processCompany(other), 'email_ready');
  return (await query(`SELECT id FROM emails WHERE company_id=$1 AND kind='initial'`, [other])).rows[0].id;
};
// Runs whatever the worker would run now (queued jobs whose time has come).
const runDueJobs = async () => {
  const out = [];
  for (let job = await claim(); job; job = await claim()) out.push(await handlers[job.type](job.payload));
  return out;
};

test('Send: one plain-text email from Gmail with the resume, recorded with ids, sent_at and an event', async () => {
  const before = await email();
  assert.equal(before.needs_review, false, JSON.stringify(before.rules.issues));
  const out = await requestSend(emailId);
  assert.equal(out.sent, true);
  const e = await email();
  assert.equal(e.status, 'sent');
  assert.equal(e.send_state, 'sent');
  assert.equal(e.sent_via, 'app');
  assert.ok(e.sent_at && e.send_requested_at && e.gmail_message_id && e.gmail_thread_id);
  assert.equal(await stageOf(id), 'sent');
  const { rows: [m] } = await query('SELECT * FROM mock_gmail WHERE id=$1', [e.gmail_message_id]);
  assert.deepEqual(m.labels, ['SENT']);
  assert.equal(m.to_addr, 'jobs@tiffinbox.example');
  assert.equal(m.has_attachment, true);
  // Deliverability: text/plain + the PDF only, one recipient, no bulk-mail headers, at most one link.
  const raw = mocks.gmail.sent[0].raw;
  assert.match(raw, /^To: jobs@tiffinbox\.example\r$/m);
  assert.doesNotMatch(raw, /^(Cc|Bcc|List-Unsubscribe|List-Id|Precedence|X-Mailer):/mi);
  assert.doesNotMatch(raw, /text\/html|<img/i);
  assert.match(raw, /Content-Type: text\/plain/);
  assert.match(raw, /Content-Type: application\/pdf; name="Kartik_Resume_Tiffinbox_Labs\.pdf"/);
  const { rows: ev } = await query(`SELECT detail FROM events WHERE company_id=$1 AND kind='email_sent'`, [id]);
  assert.equal(ev.length, 1);
  assert.equal(ev[0].detail.to, 'jobs@tiffinbox.example');

  // Reply tracking keeps working on a dashboard send.
  await mocks.gmail.simulateReply(e.gmail_thread_id, { from: 'Asha <asha@tiffinbox.example>', text: 'Hi Kartik, can you talk Thursday?' });
  const stats = await syncGmail();
  assert.equal(stats.replied, 1);
  assert.equal((await email()).status, 'replied');
});

test('double click: two Sends at once give exactly one message; later calls change nothing', async () => {
  const results = await Promise.all([requestSend(emailId), requestSend(emailId), requestSend(emailId)]);
  assert.equal(mocks.gmail.sent.length, 1, JSON.stringify(results));
  assert.equal(results.filter((r) => r.sent && !r.already).length, 1);
  assert.deepEqual(await performSend(emailId), { skipped: 'not queued by Kartik, or already sent' });
  assert.equal((await requestSend(emailId)).already, true);
  assert.equal(mocks.gmail.sent.length, 1);
});

test('the worker never sends an email Kartik did not press Send on (code and DB constraint)', async () => {
  assert.ok((await performSend(emailId)).skipped);
  assert.ok((await handlers.send_email({ emailId })).skipped);
  assert.equal(mocks.gmail.sent.length, 0);
  await assert.rejects(query(`UPDATE emails SET send_state='queued' WHERE id=$1`, [emailId]), /emails_send_requested_check/);
  // Auto-drafting (worker) only creates a draft; it never sends.
  const { autoDraftReady } = await import('../src/pipeline/drafts.js');
  await autoDraftReady();
  assert.equal(mocks.gmail.sent.length, 0);
  assert.equal((await email()).status, 'drafted');
});

test('blocked while the email needs review; "I checked it" makes it sendable', async () => {
  await query('UPDATE emails SET needs_review=true WHERE id=$1', [emailId]);
  await assert.rejects(requestSend(emailId), (err) => err.code === 'needs_review' && /Needs your check/.test(err.message));
  assert.equal(mocks.gmail.sent.length, 0);
  assert.equal((await email()).send_state, null);
  await markReviewed(emailId);
  assert.equal((await requestSend(emailId)).sent, true);
});

test('blocked for an unconfirmed contact or a suppressed address', async () => {
  await query(`UPDATE contacts SET source_kind='seen_in_search' WHERE company_id=$1`, [id]);
  await assert.rejects(requestSend(emailId), (err) => err.code === 'contact');
  await query(`UPDATE contacts SET source_kind='careers_page' WHERE company_id=$1`, [id]);
  await query(`INSERT INTO suppression(domain, reason) VALUES ('tiffinbox.example', 'test')`);
  await assert.rejects(requestSend(emailId), (err) => err.code === 'suppressed');
  assert.equal(mocks.gmail.sent.length, 0);
});

test('daily cap: 25 by default, owner setting up to 25; the warm-up applies only when turned on', async () => {
  const now = new Date('2026-12-18T10:00:00Z');
  assert.deepEqual(warmupCap(null, now), { week: 1, cap: 5 });
  assert.deepEqual(warmupCap(new Date('2026-12-12T10:00:00Z'), now), { week: 1, cap: 5 });
  assert.deepEqual(warmupCap(new Date('2026-12-10T10:00:00Z'), now), { week: 2, cap: 10 });
  assert.deepEqual(warmupCap(new Date('2026-11-01T10:00:00Z'), now), { week: 3, cap: 15 });
  assert.equal(effectiveCap({ week: 1, cap: 5 }, null), 25, 'default 25, warm-up off');
  assert.equal(effectiveCap({ week: 1, cap: 5 }, 12), 12, 'his number, warm-up off');
  assert.equal(effectiveCap({ week: 1, cap: 5 }, 12, { warmup: true }), 5, 'warm-up on: week 1 step applies');
  assert.equal(effectiveCap({ week: 1, cap: 5 }, 3, { warmup: true }), 3, 'lower wins');
  assert.equal(effectiveCap({ week: 3, cap: 15 }, null, { warmup: true }), 25, 'after the warm-up: the limit');
  await assert.rejects(saveSettings({ sendCapPerDay: 26 }), /at most 25/);
  await saveSettings({ sendCapPerDay: 25 });
  assert.equal((await sendStatus()).cap, 25);
  await saveSettings({ sendCapPerDay: 2 });
  assert.equal((await sendStatus()).cap, 2);
  await saveSettings({ sendCapPerDay: null });
  const st = await sendStatus();
  assert.equal(st.cap, 25);
  assert.equal(st.warmup, false);
  await saveSettings({ sendWarmup: true });
  assert.equal((await sendStatus()).cap, 5, 'warm-up week 1 when turned on');
  await saveSettings({ sendWarmup: false });
  assert.equal((await sendStatus()).cap, 25);
});

test('blocked over the daily cap: five sends today (warm-up on, week 1) and the sixth Send is refused', async () => {
  await saveSettings({ sendWarmup: true });
  for (let i = 0; i < 5; i++) {
    const { rows: [c] } = await query(`INSERT INTO companies(name, domain, stage) VALUES ($1,$2,'sent') RETURNING id`, [`Sent ${i}`, `sent${i}.example`]);
    await query(`INSERT INTO emails(company_id, kind, to_email, subject, body, status, sent_at) VALUES ($1,'initial',$2,'s','b','sent', now())`, [c.id, `jobs@sent${i}.example`]);
  }
  const st = await sendStatus();
  assert.equal(st.sentToday, 5);
  assert.equal(st.left, 0);
  await assert.rejects(requestSend(emailId), (err) => err.code === 'cap' && /limit is reached \(5 a day, warm-up week 1\)/.test(err.message));
  assert.equal(mocks.gmail.sent.length, 0);
});

test('a Send pressed within 4 minutes is queued ("sends at hh:mm"); the worker sends it at its slot, once', async () => {
  const second = await secondEmail();
  assert.equal((await requestSend(emailId)).sent, true);
  const q = await requestSend(second);
  assert.equal(q.queued, true);
  const gap = new Date(q.at).getTime() - Date.now();
  assert.ok(gap > 3.5 * 60_000 && gap <= 4 * 60_000 + 1000, `gap ${gap}`);
  const e2 = await email(second);
  assert.equal(e2.send_state, 'queued');
  assert.ok(e2.send_requested_at, 'the click is recorded');
  assert.equal((await requestSend(second)).already, true, 'pressing again does not queue twice');
  assert.deepEqual(await runDueJobs(), [], 'nothing is due yet');
  assert.equal(mocks.gmail.sent.length, 1);
  await query(`UPDATE jobs SET run_at = now() WHERE type='send_email'`);
  const done = await runDueJobs();
  assert.equal(done.length, 1);
  assert.equal(done[0].sent, true);
  assert.equal((await email(second)).status, 'sent');
  assert.equal(mocks.gmail.sent.length, 2);
});

test('a queued send can be cancelled and then never goes out', async () => {
  const second = await secondEmail();
  await requestSend(emailId);
  await requestSend(second);
  await cancelSend(second);
  await query(`UPDATE jobs SET run_at = now() WHERE type='send_email'`);
  await runDueJobs();
  assert.equal(mocks.gmail.sent.length, 1);
  const e2 = await email(second);
  assert.equal(e2.status, 'ready');
  assert.equal(e2.send_state, null);
});

test('an existing Gmail draft is sent as that draft: no duplicate message', async () => {
  await createGmailDraft(emailId);
  assert.equal((await query('SELECT COUNT(*)::int AS n FROM mock_gmail')).rows[0].n, 1);
  const out = await requestSend(emailId);
  assert.equal(out.sent, true);
  assert.equal(out.via, 'gmail_draft');
  const { rows } = await query('SELECT labels, draft_id FROM mock_gmail');
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].labels, ['SENT']);
  assert.equal(rows[0].draft_id, null);
  // The sync sees the sent draft and does not count it twice.
  await syncGmail();
  const e = await email();
  assert.equal(e.status, 'sent');
  assert.equal(e.sent_via, 'app');
});

test('bounce: the address is suppressed, sending pauses, the next Send is refused until resumed in Settings', async () => {
  const second = await secondEmail();
  await requestSend(emailId);
  const e = await email();
  await mocks.gmail.simulateBounce(e.gmail_thread_id, { to: e.to_email });
  const stats = await syncGmail();
  assert.equal(stats.bounced, 1);
  assert.equal(stats.replied, 0, 'a bounce is not a reply');
  const after = await email();
  assert.equal(after.send_state, 'bounced');
  assert.ok(after.bounced_at);
  assert.equal(await isSuppressed('tiffinbox.example'), true);
  const st = await sendStatus();
  assert.match(st.paused.reason, /bounced/);
  await assert.rejects(requestSend(second), (err) => err.code === 'paused');
  // No follow-up is ever prepared for a bounced address.
  await query(`UPDATE emails SET sent_at = now() - interval '10 days' WHERE id=$1`, [emailId]);
  assert.equal((await prepareFollowups()).prepared, 0);
  await resumeSending();
  assert.equal((await sendStatus()).paused, null);
  const out = await requestSend(second);
  assert.ok(out.sent || out.queued);
});

test('a queued send is held while sending is paused and goes out after Resume', async () => {
  const second = await secondEmail();
  await requestSend(emailId);
  assert.equal((await requestSend(second)).queued, true);
  const { pauseSending } = await import('../src/pipeline/send.js');
  await pauseSending('test pause');
  await query(`UPDATE jobs SET run_at = now() WHERE type='send_email'`);
  const held = await runDueJobs();
  assert.match(held[0].held, /paused/);
  assert.equal((await email(second)).send_state, 'queued');
  assert.equal(mocks.gmail.sent.length, 1);
  await resumeSending();
  await query(`UPDATE jobs SET run_at = now() WHERE type='send_email' AND status='queued'`);
  await runDueJobs();
  assert.equal((await email(second)).status, 'sent');
});

test('follow-ups are drafted, never sent on their own; Send works for them after the first email went out', async () => {
  await requestSend(emailId);
  await query(`UPDATE emails SET sent_at = now() - interval '7 days', send_started_at = now() - interval '7 days' WHERE id=$1`, [emailId]);
  assert.equal((await prepareFollowups()).prepared, 1);
  assert.equal(mocks.gmail.sent.length, 1, 'preparing a follow-up does not send it');
  const f = (await query(`SELECT * FROM emails WHERE company_id=$1 AND kind='followup'`, [id])).rows[0];
  assert.equal(f.status, 'drafted');
  assert.doesNotMatch(f.body, /fund|round|investor/i);
  const out = await requestSend(f.id);
  assert.equal(out.sent, true);
  const sentF = await email(f.id);
  assert.equal(sentF.status, 'sent');
  assert.equal(sentF.gmail_thread_id, (await email()).gmail_thread_id, 'same thread');
  assert.equal(mocks.gmail.sent.length, 2);
});

test('only the logged-in owner can press Send (POST with session + CSRF header)', async () => {
  const server = createApp().listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const anon = await fetch(`${base}/api/emails/${emailId}/send`, { method: 'POST', headers: { 'x-requested-with': 'fetch' } });
    assert.equal(anon.status, 401);
    const login = await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: 'test-password' }) });
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const noCsrf = await fetch(`${base}/api/emails/${emailId}/send`, { method: 'POST', headers: { cookie } });
    assert.equal(noCsrf.status, 403);
    assert.equal(mocks.gmail.sent.length, 0);
    const page = await (await fetch(`${base}/api/companies/${id}`, { headers: { cookie } })).json();
    assert.equal(page.send[emailId].can, true, JSON.stringify(page.send[emailId]));
    const ok = await fetch(`${base}/api/emails/${emailId}/send`, { method: 'POST', headers: { cookie, 'x-requested-with': 'fetch' } });
    assert.equal(ok.status, 200);
    assert.equal((await ok.json()).sent, true);
    const again = await (await fetch(`${base}/api/companies/${id}`, { headers: { cookie } })).json();
    assert.equal(again.send[emailId].can, false);
    assert.equal(again.sendStatus.sentToday, 1);
  } finally {
    server.close();
  }
});
