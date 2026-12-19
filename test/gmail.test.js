// Gmail drafts via mock Gmail, .eml fallback, sent/reply tracking, follow-up timing, suppression.
import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { discover } from '../src/pipeline/discover.js';
import { processCompany } from '../src/pipeline/run.js';
import { writeEmail } from '../src/pipeline/writer.js';
import { createGmailDraft, exportEml, GmailNotConnectedError } from '../src/pipeline/drafts.js';
import { syncGmail, prepareFollowups, isNegativeReply } from '../src/pipeline/tracker.js';
import { isSuppressed } from '../src/lib/store.js';
import { createMockGmail } from '../src/providers/gmail/mock.js';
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

const email = async () => (await query('SELECT * FROM emails WHERE id=$1', [emailId])).rows[0];
const daysAgo = (n) => new Date(Date.now() - n * 86400_000);

test('creating a draft does not send it; the resume is attached', async () => {
  const out = await createGmailDraft(emailId);
  const e = await email();
  assert.equal(e.status, 'drafted');
  assert.equal(e.gmail_draft_id, out.draftId);
  assert.equal(await stageOf(id), 'drafted');
  const { rows: [m] } = await query('SELECT * FROM mock_gmail WHERE draft_id=$1', [out.draftId]);
  assert.deepEqual(m.labels, ['DRAFT']);
  assert.equal(m.to_addr, 'jobs@tiffinbox.example');
  assert.equal(m.has_attachment, true);
  await assert.rejects(createGmailDraft(emailId), /already in Gmail/);
  // Creating a draft sends nothing.
  assert.equal(mocks.gmail.sent.length, 0);
});

test('without Gmail connected the draft button falls back to a .eml export', async () => {
  const gmail = createMockGmail();
  gmail.status = async () => ({ connected: false, email: null, mode: 'gmail' });
  useMocks({ gmail });
  await assert.rejects(createGmailDraft(emailId), GmailNotConnectedError);
  const { filename, raw } = await exportEml(emailId);
  assert.equal(filename, 'tiffinbox-labs-outreach.eml');
  assert.match(raw, /^X-Unsent: 1$/m);
  assert.match(raw, /^To: jobs@tiffinbox\.example$/m);
  // Tailoring is on by default: the attachment is the resume tailored to this job post.
  assert.match(raw, /Content-Disposition: attachment; filename="Kartik_Resume_Tiffinbox_Labs\.pdf"/);
  assert.match(raw, /^Subject: \S/m);
  assert.doesNotMatch(raw, /^(Cc|Bcc|List-Unsubscribe|Precedence):/mi, 'no bulk-mail headers');
  assert.equal((await email()).status, 'ready');
});

test('sync detects Sent, then a reply from their domain', async () => {
  const { draftId, threadId } = await createGmailDraft(emailId);
  assert.equal((await syncGmail()).sent, 0);
  await mocks.gmail.simulateSend(draftId, daysAgo(1));
  const s1 = await syncGmail();
  assert.equal(s1.sent, 1);
  assert.equal(await stageOf(id), 'sent');
  assert.ok((await email()).sent_at);
  // A reply from another domain does not count.
  await mocks.gmail.simulateReply(threadId, { from: 'someone@gmail.com', text: 'hi' });
  assert.equal((await syncGmail()).replied, 0);
  await mocks.gmail.simulateReply(threadId, { from: 'Asha <asha@tiffinbox.example>', text: 'Hi Kartik, can you talk Thursday?' });
  const s2 = await syncGmail();
  assert.equal(s2.replied, 1);
  assert.equal(await stageOf(id), 'replied');
  assert.match((await email()).reply_snippet, /Thursday/);
  assert.equal(await isSuppressed('tiffinbox.example'), false);
});

test('a deleted draft sends the company back to Email ready', async () => {
  const { draftId } = await createGmailDraft(emailId);
  await query('DELETE FROM mock_gmail WHERE draft_id=$1', [draftId]);
  const s = await syncGmail();
  assert.equal(s.draftsRemoved, 1);
  assert.equal(await stageOf(id), 'email_ready');
  assert.equal((await email()).status, 'ready');
});

test('follow-up is prepared only after 6 days without a reply, once, in the same thread', async () => {
  const { draftId, threadId } = await createGmailDraft(emailId);
  await mocks.gmail.simulateSend(draftId, daysAgo(5));
  await syncGmail();
  assert.equal((await prepareFollowups()).prepared, 0, 'too early at 5 days');
  await query('UPDATE emails SET sent_at=$2 WHERE id=$1', [emailId, daysAgo(7)]);
  assert.equal((await prepareFollowups()).prepared, 1);
  const { rows: [f] } = await query(`SELECT * FROM emails WHERE company_id=$1 AND kind='followup'`, [id]);
  assert.equal(f.status, 'drafted');
  assert.equal(f.gmail_thread_id, threadId);
  assert.match(f.subject, /^Re: /);
  assert.equal(f.rules.passed, true, JSON.stringify(f.rules.issues));
  const { rows: thread } = await query('SELECT labels FROM mock_gmail WHERE thread_id=$1 ORDER BY internal_date', [threadId]);
  assert.deepEqual(thread.map((t) => t.labels[0]), ['SENT', 'DRAFT']);
  assert.equal((await prepareFollowups()).prepared, 0, 'never a second follow-up');
});

test('no follow-up when they replied', async () => {
  const { draftId, threadId } = await createGmailDraft(emailId);
  await mocks.gmail.simulateSend(draftId, daysAgo(8));
  await mocks.gmail.simulateReply(threadId, { from: 'jobs@tiffinbox.example', text: 'Thanks, we will get back to you.' });
  await syncGmail();
  assert.equal((await prepareFollowups()).prepared, 0);
});

test('"no openings" is not a stop request: no follow-up and no new first email, but a thank-you answer can still go', async () => {
  const { draftId, threadId } = await createGmailDraft(emailId);
  await mocks.gmail.simulateSend(draftId, daysAgo(2));
  await syncGmail();
  await mocks.gmail.simulateReply(threadId, { from: 'jobs@tiffinbox.example', text: 'Hi, we have no openings right now.\n\nOn Mon, Kartik wrote:\n> Hi team, I would love to join' });
  const s0 = await syncGmail();
  assert.equal(s0.suppressed, 0);
  assert.equal(await isSuppressed('tiffinbox.example'), false);
  assert.equal(s0.replyDrafts, 1, 'an answer is drafted for him to review');
  await query(`UPDATE emails SET sent_at=$2 WHERE id=$1`, [emailId, daysAgo(10)]);
  assert.equal((await prepareFollowups()).prepared, 0);
  await assert.rejects(writeEmail(id, { force: true }), /already/i);
});

test('"please stop emailing us" suppresses the domain; nothing is drafted to it again', async () => {
  const { draftId, threadId } = await createGmailDraft(emailId);
  await mocks.gmail.simulateSend(draftId, daysAgo(2));
  await syncGmail();
  await mocks.gmail.simulateReply(threadId, { from: 'jobs@tiffinbox.example', text: 'Please stop emailing us.\n\nOn Mon, Kartik wrote:\n> Hi team, I would love to join' });
  const s = await syncGmail();
  assert.equal(s.suppressed, 1);
  assert.equal(await isSuppressed('tiffinbox.example'), true);
  await query(`UPDATE emails SET sent_at=$2 WHERE id=$1`, [emailId, daysAgo(10)]);
  assert.equal((await prepareFollowups()).prepared, 0);
  await assert.rejects(writeEmail(id, { force: true }), /suppression|already a Gmail draft/);
  // A new email row for the same domain cannot be drafted either.
  await query(`DELETE FROM emails WHERE company_id=$1`, [id]);
  await query(`INSERT INTO emails(id, company_id, kind, to_email, subject, body) VALUES (999, $1, 'initial', 'jobs@tiffinbox.example', 's', 'b')`, [id]);
  await assert.rejects(createGmailDraft(999), /suppression/);
});

test('negative reply detection ignores quoted text', () => {
  assert.equal(isNegativeReply('Not interested, thanks.'), true);
  assert.equal(isNegativeReply('Please unsubscribe me'), true);
  assert.equal(isNegativeReply('STOP'), true);
  assert.equal(isNegativeReply('We are not hiring at the moment.'), true);
  assert.equal(isNegativeReply('Sounds great, let us talk Friday.\n\nOn Tue Kartik wrote:\n> not interested in anything else'), false);
  assert.equal(isNegativeReply('We cannot stop thinking about your project, it is a long and detailed message that keeps going for a while.'), false);
});
