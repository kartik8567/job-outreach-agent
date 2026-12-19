// Replies from companies: stored in full, sorted by kind, answered with a draft Kartik reviews and sends himself.
// Mock LLM and mock Gmail only.
import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { discover } from '../src/pipeline/discover.js';
import { processCompany } from '../src/pipeline/run.js';
import { createGmailDraft } from '../src/pipeline/drafts.js';
import { syncGmail } from '../src/pipeline/tracker.js';
import { requestSend } from '../src/pipeline/send.js';
import { saveEditedEmail, writeEmail } from '../src/pipeline/writer.js';
import { replyText, saveOwnReplyDraft, processReply, dropInventedAvailability } from '../src/pipeline/replies.js';
import { isOpinionClaim } from '../src/pipeline/checker.js';
import { isSuppressed, saveSettings } from '../src/lib/store.js';
import { REPLY_STYLE_EXAMPLE } from '../src/pipeline/prompts.js';
import { checkRules } from '../src/pipeline/rules.js';
import { createApp } from '../src/server/app.js';
import { resetDb, useMocks, closeDb, query, companyId, stageOf } from './helpers.js';

after(closeDb);
let mocks;
let id;
let emailId;
let threadId;
let subject;
const daysAgo = (n) => new Date(Date.now() - n * 86400_000);

beforeEach(async () => {
  await resetDb();
  mocks = useMocks();
  await discover();
  id = await companyId('tiffinbox.example');
  assert.equal(await processCompany(id), 'email_ready');
  emailId = (await query(`SELECT id FROM emails WHERE company_id=$1 AND kind='initial'`, [id])).rows[0].id;
  const d = await createGmailDraft(emailId);
  threadId = d.threadId;
  await mocks.gmail.simulateSend(d.draftId, daysAgo(2));
  await syncGmail();
  subject = (await query('SELECT subject FROM emails WHERE id=$1', [emailId])).rows[0].subject;
});

async function theyReply(text, { from = 'Asha Rao <asha@tiffinbox.example>', at = new Date() } = {}) {
  await mocks.gmail.simulateReply(threadId, { from, text, at, subject: `Re: ${subject}` });
  return syncGmail();
}
const replies = async () => (await query('SELECT * FROM replies WHERE company_id=$1 ORDER BY id', [id])).rows;
const answers = async () => (await query(`SELECT * FROM emails WHERE company_id=$1 AND kind='reply' ORDER BY id`, [id])).rows;

test('reply text: quoted history, "On ... wrote:" and the signature are removed', () => {
  const t = 'Hi Kartik,\n\nThanks! Can we talk Friday?\n\nBest,\nAsha\n--\nAsha Rao | Tiffinbox\n\nOn Mon, 14 Dec 2026 at 10:02, Kartik Kuhar <\nkartik@example.com> wrote:\n> Hi team,\n> I built...';
  assert.equal(replyText(t), 'Hi Kartik,\n\nThanks! Can we talk Friday?\n\nBest,\nAsha');
  assert.equal(replyText('Sure.\n\nSent from my iPhone'), 'Sure.');
  assert.equal(replyText('Ok\n\n-----Original Message-----\nFrom: x'), 'Ok');
  assert.equal(replyText('Yes\nFrom: Kartik <k@x.com>\nSent: Monday\n\nold text'), 'Yes');
  // Zoho puts the quote header on the signature line.
  assert.equal(replyText('Best regards,\nZainab Arif\nFounder, Starloom AI  ---- On Fri, 18 Dec 2026 16:34:44 +0500 Kartik Kuhar <k@x.com> wrote ----\n\n Hi Zainab,\nold text'),
    'Best regards,\nZainab Arif\nFounder, Starloom AI');
});

test('a [fill in: ...] note does not count toward the reply word limit', () => {
  const para = 'Thanks for writing back, it was good to hear about the engine and the plan for the connectors. ';
  const body = `Hi Asha,\n\n${para.repeat(7)}\n\nOn the intro, [fill in: ${'yes or no and who to introduce, with a line of context '.repeat(3)}]\n\nWould a 15-minute call this week work?\n\nThanks,`;
  const withNote = checkRules({ subject: 'Re: hello', body, kind: 'reply', replyKind: 'question' });
  assert.ok(!withNote.issues.some((i) => i.rule === 'word_count'), JSON.stringify(withNote.issues));
  const long = checkRules({ subject: 'Re: hello', body: body.replace(/\[fill in:[^\]]*\]/, para.repeat(3)), kind: 'reply', replyKind: 'question' });
  assert.ok(long.issues.some((i) => i.rule === 'word_count'));
});

test('availability he never gave is dropped in code; a time they offered can be accepted; offers and views are not facts', () => {
  assert.equal(dropInventedAvailability('Would a 15-minute call this week or next work? I\'m free most afternoons.\n\nThanks,', {}),
    'Would a 15-minute call this week or next work?\n\nThanks,');
  assert.equal(dropInventedAvailability('Happy to chat. I can start next month.', {}), 'Happy to chat.');
  assert.equal(dropInventedAvailability('Thursday at 4 pm works, I am free then.', { proposed_times: ['Thursday 4 pm'] }), 'Thursday at 4 pm works, I am free then.');
  assert.equal(dropInventedAvailability('I can start [fill in: earliest start date].', {}), 'I can start [fill in: earliest start date].');
  assert.equal(isOpinionClaim({ about: 'candidate', kind: 'fact', claim: 'The sender offers to ask the team at 360 Digital Transformation about an intro.' }), true);
  assert.equal(isOpinionClaim({ about: 'candidate', kind: 'fact', claim: 'The sender thinks silent Razorpay breaks are what Starloom should catch.' }), true);
  assert.equal(isOpinionClaim({ about: 'candidate', kind: 'fact', claim: 'The sender built a Razorpay checkout integration.' }), false);
});

test('interested: the full reply is stored, a draft answer is ready for review, and nothing is sent', async () => {
  const stats = await theyReply('Hi Kartik,\n\nThanks for writing. Could we do a call on Thursday at 4 pm?\n\nAsha\n\nOn Mon, Kartik wrote:\n> old');
  assert.equal(stats.replies, 1);
  const [r] = await replies();
  assert.equal(r.body, 'Hi Kartik,\n\nThanks for writing. Could we do a call on Thursday at 4 pm?\n\nAsha');
  assert.equal(r.from_email, 'asha@tiffinbox.example');
  assert.equal(r.kind, 'interested');
  assert.equal(r.state, 'draft_ready');
  assert.ok(r.rfc_message_id);
  const [a] = await answers();
  assert.equal(a.id, Number(r.draft_email_id));
  assert.equal(a.to_email, 'asha@tiffinbox.example', 'to the person who wrote, not the role inbox');
  assert.equal(a.subject, `Re: ${subject}`);
  assert.equal(a.status, 'ready');
  assert.equal(a.gmail_draft_id, null, 'never a Gmail draft');
  assert.match(a.body, /^Hi Asha,/);
  assert.match(a.body, /Thursday/);
  assert.equal(a.rules.passed, true, JSON.stringify(a.rules.issues));
  assert.equal(a.send_requested_at, null);
  assert.equal(mocks.gmail.sent.length, 0, 'never sent on its own');
  const { rows: usage } = await query(`SELECT count(*)::int AS n FROM api_usage WHERE stage='reply' AND company_id=$1`, [id]);
  assert.ok(usage[0].n >= 2 && usage[0].n <= 3, `one classify + one draft (+ the fact check), got ${usage[0].n}`);
  assert.ok(Number(r.cost_usd) > 0, 'the cost of this reply is recorded');
  // Sync again: nothing new, no second draft, no second paid call.
  await syncGmail();
  assert.equal((await answers()).length, 1);
  const { rows: again } = await query(`SELECT count(*)::int AS n FROM api_usage WHERE stage='reply'`);
  assert.equal(again[0].n, usage[0].n);
});

test('not now: interest in what they are building now and an offer of a small paid task; the domain is not suppressed', async () => {
  await theyReply('Hi Kartik, we are not hiring right now. We are building the core engine first, and I have added you to our list for later.');
  const [r] = await replies();
  assert.equal(r.kind, 'not_now');
  const [a] = await answers();
  assert.match(a.body, /core engine/);
  assert.match(a.body, /paid task|take-home/);
  assert.equal(a.rules.passed, true, JSON.stringify(a.rules.issues));
  assert.equal(await isSuppressed('tiffinbox.example'), false);
  assert.notEqual(await stageOf(id), 'suppressed');
});

test('a question about salary gets a [fill in] placeholder, is flagged, and cannot be sent until it is filled in', async () => {
  await theyReply('Hi Kartik, thanks. What is your expected salary? Also, can you share your resume?');
  const [r] = await replies();
  assert.equal(r.kind, 'question');
  const [a] = await answers();
  assert.match(a.body, /\[fill in: expected salary\]/);
  assert.equal(a.needs_review, true);
  assert.deepEqual(a.checker.fill_in, ['[fill in: expected salary]']);
  await assert.rejects(requestSend(a.id), (err) => err.code === 'fill_in' && /Fill in expected salary first/.test(err.message));
  // He writes the number himself; then it can go (still one click on Send).
  await saveEditedEmail(a.id, { subject: a.subject, body: a.body.replace('[fill in: expected salary]', 'around 8 LPA, and I am open to discussing it') });
  const { rows: [b] } = await query('SELECT * FROM emails WHERE id=$1', [a.id]);
  assert.doesNotMatch(b.body, /fill in/);
  const out = await requestSend(a.id);
  assert.ok(out.sent || out.queued, JSON.stringify(out));
  // They asked for the resume, so it is attached.
  if (out.sent) assert.match(mocks.gmail.sent.at(-1).raw, /Content-Disposition: attachment/);
});

test('rejection: a short gracious draft and the outcome becomes Rejected', async () => {
  await theyReply('Hi Kartik, thank you for your interest. We have decided not to move forward as the position has been filled.');
  const [r] = await replies();
  assert.equal(r.kind, 'rejection');
  assert.equal(await stageOf(id), 'rejected');
  const [a] = await answers();
  assert.ok(a, 'a gracious answer is drafted');
  assert.doesNotMatch(a.body, /15-minute|call/i);
  assert.equal(a.rules.passed, true, JSON.stringify(a.rules.issues));
});

test('automatic reply: no draft, marked "no reply needed"', async () => {
  await theyReply('I am out of the office until 4 January with limited access to email.');
  const [r] = await replies();
  assert.equal(r.kind, 'auto_reply');
  assert.equal(r.state, 'no_reply_needed');
  assert.equal((await answers()).length, 0);
});

test('stop: the company goes on the do-not-contact list and no draft is written', async () => {
  await theyReply('Please remove me from your list and do not email us again.');
  const [r] = await replies();
  assert.equal(r.kind, 'stop');
  assert.equal(r.state, 'no_reply_needed');
  assert.equal(await isSuppressed('tiffinbox.example'), true);
  assert.equal(await stageOf(id), 'suppressed');
  assert.equal((await answers()).length, 0);
});

test('Send on an answer: same Gmail thread, In-Reply-To and References to their message, "Re:" subject, the person who wrote, no resume unless asked', async () => {
  await theyReply('Hi Kartik, thanks for the note. Could we do a call on Friday?');
  const [r] = await replies();
  const [a] = await answers();
  assert.equal(a.needs_review, false, JSON.stringify(a.checker?.issues));
  const out = await requestSend(a.id);
  assert.equal(out.sent, true, JSON.stringify(out));
  const sent = mocks.gmail.sent.at(-1);
  assert.match(sent.raw, new RegExp(`^In-Reply-To: ${r.rfc_message_id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\r$`, 'm'));
  assert.match(sent.raw, /^References: <.+>\r$/m);
  assert.match(sent.raw, /^To: asha@tiffinbox\.example\r$/m);
  assert.match(sent.raw, new RegExp(`^Subject: Re: `, 'm'));
  assert.doesNotMatch(sent.raw, /Content-Disposition: attachment/, 'no resume unless they asked');
  const { rows: [m] } = await query('SELECT thread_id FROM mock_gmail WHERE id=$1', [sent.id]);
  assert.equal(m.thread_id, threadId, 'in the same conversation');
  assert.equal((await replies())[0].state, 'sent');
  // Pressing Send again sends nothing more.
  const again = await requestSend(a.id);
  assert.equal(again.already, true);
  assert.equal(mocks.gmail.sent.length, 1);
});

test('an answer never counts as a second first email; the daily limit and the bounce pause still apply', async () => {
  await theyReply('Hi Kartik, thanks for the note. Could we do a call on Friday?');
  const [a] = await answers();
  await saveSettings({ sendCapPerDay: 0 });
  await assert.rejects(requestSend(a.id), (err) => err.code === 'cap');
  await saveSettings({ sendCapPerDay: null });
  await query(`INSERT INTO settings(key, value) VALUES ('sendPaused', '{"reason":"bounce"}') ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value`);
  await assert.rejects(requestSend(a.id), (err) => err.code === 'paused');
  await query(`DELETE FROM settings WHERE key='sendPaused'`);
  const out = await requestSend(a.id);
  assert.equal(out.sent, true);
  // A new first email to the same company is still refused.
  await assert.rejects(writeEmail(id, { force: true }), /Already emailed|already/i);
});

test('several replies in one conversation: only the newest gets a draft; if Kartik answered in Gmail, none', async () => {
  await theyReply('Hi Kartik, thanks. Can you share your GitHub?', { at: daysAgo(1) });
  const first = (await answers())[0];
  assert.ok(first);
  await theyReply('Also, could we do a call on Friday?', { from: 'Ravi <ravi@tiffinbox.example>' });
  const rs = await replies();
  assert.deepEqual(rs.map((r) => r.state), ['superseded', 'draft_ready']);
  const as = await answers();
  assert.equal(as.length, 1, 'the older draft is dropped');
  assert.equal(as[0].to_email, 'ravi@tiffinbox.example');
  // Kartik answers Ravi in Gmail himself: the draft goes, nothing is left to send.
  await mocks.gmail.simulateOwnReply(threadId, { to: 'ravi@tiffinbox.example', at: new Date(Date.now() + 1000) });
  await syncGmail();
  assert.equal((await replies()).at(-1).state, 'answered_in_gmail');
  assert.equal((await answers()).length, 0);
});

test('backfill: a reply seen before (only a cut-off snippet) is stored in full, and an answer Kartik wrote is saved as the draft', async () => {
  // The state before this feature: the email is marked replied with a 500-character snippet; no replies row.
  const long = `Hi Kartik,\n\nYou're right about Razorpay. ${'Right now we are building the core engine, the part every connector runs on. '.repeat(8)}Would you like to stay in touch?\n\nZainab`;
  await mocks.gmail.simulateReply(threadId, { from: 'Zainab <zainab@tiffinbox.example>', text: long, subject: `Re: ${subject}` });
  await syncGmail({ draftReplies: false });
  const [r] = await replies();
  assert.equal(r.body, long);
  assert.ok(r.body.length > 500);
  assert.equal(r.state, 'new');
  // Classify only, then save his own answer (no paid draft).
  await query(`UPDATE replies SET kind='not_now' WHERE id=$1`, [r.id]);
  const out = await saveOwnReplyDraft(r.id, REPLY_STYLE_EXAMPLE.replace('Hi Zainab,', 'Hi Zainab,'));
  const [a] = await answers();
  assert.equal(a.id, out.emailId);
  assert.equal(a.model, 'kartik');
  assert.equal(a.rules.passed, true, JSON.stringify(a.rules.issues));
  assert.equal((await replies())[0].state, 'draft_ready');
  const { rows: w } = await query(`SELECT count(*)::int AS n FROM api_usage WHERE stage='reply'`);
  assert.ok(w[0].n <= 1, 'at most the fact check; no paid draft');
});

test('the app shows it: Today says the draft is ready, the review queue opens it first, Emails lists the reply with its state', async () => {
  await theyReply('Hi Kartik, thanks for the note. Could we do a call on Friday?');
  const [a] = await answers();
  const server = createApp().listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const login = await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-requested-with': 'fetch' }, body: JSON.stringify({ password: 'test-password' }) });
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const get = async (p) => (await fetch(`${base}${p}`, { headers: { cookie, 'x-requested-with': 'fetch' } })).json();
    const home = await get('/api/home');
    const item = home.replies.find((x) => Number(x.id) === Number(id));
    assert.equal(item.state, 'draft_ready');
    assert.equal(Number(item.draft_email_id), a.id);
    const q = await get('/api/review/queue');
    assert.equal(q.queue[0].id, a.id, 'answers to replies come first');
    const em = await get('/api/emails?tab=replied');
    const orig = em.rows.find((x) => x.id === Number(emailId));
    assert.match(orig.reason, /Draft ready/);
    const co = await get(`/api/companies/${id}`);
    assert.equal(co.replies.length, 1);
    assert.match(co.replies[0].body, /Friday/);
    assert.ok(co.replyRedraftUsd > 0);
    // Regenerate (paid) writes a new version of the same draft row.
    const re = await fetch(`${base}/api/replies/${co.replies[0].id}/regenerate`, { method: 'POST', headers: { cookie, 'x-requested-with': 'fetch' } });
    assert.equal(re.status, 200);
    const [b] = await answers();
    assert.equal(b.id, a.id);
    assert.equal(b.version, a.version + 1);
    assert.equal(mocks.gmail.sent.length, 0);
  } finally { server.close(); }
});

test('processReply refuses to redraft an answer that was already sent', async () => {
  await theyReply('Hi Kartik, thanks for the note. Could we do a call on Friday?');
  const [a] = await answers();
  await requestSend(a.id);
  const [r] = await replies();
  await assert.rejects(processReply(r.id, { regenerate: true }), /Sent|nothing to redraft/);
});
