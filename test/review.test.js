// The review flow: the writer's current shape (hook, proof with numbers, optional plan and P.S.), one-click fixes for
// emails written before the current rules, the Emails tabs and the review queue, and the Adzuna / Jooble sources.
// Mock providers only: no live model or API calls.
import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { discover } from '../src/pipeline/discover.js';
import { processCompany } from '../src/pipeline/run.js';
import { createGmailDraft } from '../src/pipeline/drafts.js';
import { sendBlocker, requestSend } from '../src/pipeline/send.js';
import { assembleBody, writeEmail, styleExamples } from '../src/pipeline/writer.js';
import { checkRules, splitSignature, wordCount, BODY_MIN_WORDS, BODY_MAX_WORDS } from '../src/pipeline/rules.js';
import { chooseExtras, chooseAngle } from '../src/pipeline/angle.js';
import { isOpinionClaim } from '../src/pipeline/checker.js';
import { fixCandidates, autoFixEmail, freeFixEmail, skipFailingIcp } from '../src/pipeline/autofix.js';
import { emailList, queueOrder } from '../src/server/emails.js';
import { parseAdzuna, parseJooble, dedupePosts, adzunaUrl, ADZUNA_QUERIES, JOOBLE_QUERIES, JOOBLE_BASE } from '../src/sources/jobapis.js';
import { signature, loadProfile } from '../src/lib/profile.js';
import { createMockHttp } from '../src/providers/http/mock.js';
import { createApp } from '../src/server/app.js';
import { resetDb, useMocks, closeDb, query, companyId } from './helpers.js';

after(closeDb);
let mocks;
beforeEach(async () => {
  await resetDb();
  mocks = useMocks();
});

const sig = () => signature(loadProfile());
const initial = async (cid) => (await query(`SELECT * FROM emails WHERE company_id=$1 AND kind='initial'`, [cid])).rows[0];

async function written(domain = 'tiffinbox.example') {
  await discover();
  const id = await companyId(domain);
  assert.equal(await processCompany(id), 'email_ready');
  return { id, email: await initial(id) };
}

// The old style the owner saw block Send (Creme Castle): long, funding, two links, no contractions.
const OLD_BODY = (name) => `Hi ${name} team,

I have been following ${name} for a while and I am impressed by the Series A news and the way the team has grown the product across many cities and many customers. The attention to detail in every release is clear and the product feels considered and complete in every way that matters to customers.

At my last role I built a lead pipeline that took 1,832 raw leads down to 903 de-duplicated ones, and I also rebuilt the call queue so that it refreshed every 15 minutes for the sales team. I have also built a RAG chatbot over more than 5,000 chunks with measured retrieval accuracy. You can see more at https://example.com/portfolio and https://github.com/someone.

I would welcome the chance to discuss how I could contribute to the engineering team. Would you be open to a 15-minute call this week? My resume is attached.

Thanks,`;

test('writer: hook, proof with a number, the ask; 100-140 words; P.S. and 30-day plan only when chosen in code', async () => {
  const { email } = await written();
  const text = splitSignature(email.body, sig());
  const words = wordCount(text);
  assert.ok(words >= BODY_MIN_WORDS && words <= BODY_MAX_WORDS, `${words} words`);
  assert.match(text, /part of the team/i);
  assert.match(text, /15-minute call this week/);
  assert.match(text, /My resume is attached\./);
  assert.match(text, /\d/, 'a real number from the resume');
  assert.equal(email.proof.plan, /first 30 days/i.test(text));
  assert.equal(email.proof.ps, /^P\.S\. /m.test(email.body));
  if (email.proof.ps) assert.ok(email.body.indexOf('P.S.') > email.body.indexOf(sig()), 'the P.S. follows the signature');
  assert.equal(email.rules.passed, true, JSON.stringify(email.rules.issues));
  assert.ok(email.subject.split(/\s+/).length <= 6, email.subject);
  assert.ok(!/:/.test(email.subject));
});

test('extras rotate: a 30-day plan in about half the emails, a P.S. in about 2 of 5 and never twice in a row', () => {
  let recent = [];
  const seq = [];
  for (let i = 0; i < 20; i++) { const x = chooseExtras(recent); seq.push(x); recent = [x, ...recent]; }
  const plans = seq.filter((x) => x.plan).length;
  const ps = seq.filter((x) => x.ps).length;
  assert.ok(plans >= 8 && plans <= 12, `plans ${plans}`);
  assert.ok(ps >= 6 && ps <= 9, `ps ${ps}`);
  for (let i = 1; i < seq.length; i++) assert.ok(!(seq[i].ps && seq[i - 1].ps), 'no P.S. twice in a row');
  // The question angle needs a sourced basis, and never twice in a row.
  const brief = { recent: [{ text: 'Shipped a Stripe demo for checkout', source_url: 'https://x.example/blog' }] };
  assert.equal(chooseAngle({ brief, recent: [] }).angle, 'gap');
  assert.equal(chooseAngle({ brief, recent: ['gap'] }).angle, 'software_angle');
  assert.equal(chooseAngle({ brief: { recent: [] }, recent: [] }).angle, 'software_angle');
});

test('a P.S. is kept after the signature and counted; long subjects and old-style bodies fail the rules', () => {
  const s = sig();
  const { text, body } = assembleBody('Hi Acme team,\n\nGreat demo.\n\nThanks,\nP.S. One small idea for the onboarding flow.', s);
  assert.ok(body.endsWith('P.S. One small idea for the onboarding flow.'));
  assert.ok(body.indexOf(s) < body.indexOf('P.S.'));
  assert.match(splitSignature(body, s), /P\.S\. One small idea/);
  assert.match(text, /P\.S\./);
  const r = checkRules({ subject: 'A subject that is much too long to read', body: `${OLD_BODY('Creme Castle')}\n${s}`, signature: s, track: 'funded' });
  const rules = new Set(r.issues.map((i) => i.rule));
  for (const k of ['word_count', 'funding', 'links', 'contractions', 'subject']) assert.ok(rules.has(k), `${k} flagged: ${[...rules]}`);
});

test('checker: a pattern, a 30-day plan and a P.S. idea are opinions; a resume claim with a number is not', () => {
  assert.equal(isOpinionClaim({ claim: 'Teams building payment flows usually hit messy webhook retries as usage grows.', kind: 'fact', about: 'company' }), true);
  assert.equal(isOpinionClaim({ claim: "In my first 30 days I'd turn one manual step into a tested service.", kind: 'fact', about: 'candidate' }), true);
  assert.equal(isOpinionClaim({ claim: 'P.S. Happy to sketch that first piece before we talk.', kind: 'fact', about: 'candidate' }), true);
  assert.equal(isOpinionClaim({ claim: 'He cut 1,832 leads down to 903 de-duplicated ones.', kind: 'fact', about: 'candidate' }), false);
  assert.equal(isOpinionClaim({ claim: 'Their demo uses Stripe.', kind: 'fact', about: 'company' }), false);
});

test('style examples are read from the approved emails without changing them', async () => {
  const { id, email } = await written();
  const other = await companyId('ledgerly.example');
  assert.equal(await processCompany(other), 'email_ready');
  const before = await initial(id);
  const ex = await styleExamples(other);
  // Example ids come from config (5, 11 by default); in the test DB they may not exist: nothing is changed either way.
  assert.ok(Array.isArray(ex));
  const afterRow = await initial(id);
  assert.equal(afterRow.updated_at.getTime(), before.updated_at.getTime());
  assert.equal(afterRow.body, email.body);
});

test('old-style unsent email: Send is blocked with the rule failure, and the free fix repairs it in code (no model call)', async () => {
  const { id, email } = await written();
  await query('UPDATE emails SET body=$2, subject=$3 WHERE id=$1', [email.id, `${OLD_BODY('Tiffinbox')}\n${sig()}`, 'Congrats on the Series A round and your growth']);
  const block = await sendBlocker({ ...email, body: `${OLD_BODY('Tiffinbox')}\n${sig()}`, subject: 'Congrats on the Series A round and your growth', domain: 'tiffinbox.example' });
  assert.equal(block.code, 'rules');
  assert.ok(block.issues.length >= 3);
  const cands = await fixCandidates();
  assert.deepEqual(cands.map((c) => c.id), [email.id]);
  const calls = mocks.llm.calls.length;
  const out = await freeFixEmail(email.id);
  assert.equal(mocks.llm.calls.length, calls, 'no model call');
  assert.ok(!/series a|https?:/i.test(out.email.body));
  // What code cannot do (add a short sentence) is left for him to edit, and no paid rewrite is offered for it.
  assert.deepEqual(out.remaining.facts, []);
  // (A subject about funding cannot be reworded in code: it is listed for him to edit, like the missing short sentence.)
  assert.ok(out.remaining.rules.every((r) => /short sentence|words; minimum|Mentions funding/.test(r)), JSON.stringify(out.remaining));
  await assert.rejects(autoFixEmail(email.id), /No fact problem/);
  const { rows: [ev] } = await query(`SELECT detail FROM events WHERE company_id=$1 AND kind='email_freefix'`, [id]);
  assert.ok(ev.detail.changes.length >= 3);
});

test('a Gmail-drafted email is rewritten in the app; the old Gmail draft is left untouched and marked out of date', async () => {
  const { id, email } = await written();
  await createGmailDraft(email.id);
  const drafted = await initial(id);
  assert.equal(drafted.status, 'drafted');
  const { rows: [draftBefore] } = await query('SELECT * FROM mock_gmail WHERE id=$1', [drafted.gmail_draft_id]);
  await query('UPDATE emails SET body=$2 WHERE id=$1', [email.id, `${OLD_BODY('Tiffinbox')}\n${sig()}`]);
  const out = (await freeFixEmail(email.id)).email;
  assert.equal(out.status, 'ready');
  assert.equal(out.gmail_draft_id, null);
  assert.equal(out.stale_gmail_draft.id, drafted.gmail_draft_id);
  const { rows: [draftAfter] } = await query('SELECT * FROM mock_gmail WHERE id=$1', [drafted.gmail_draft_id]);
  assert.deepEqual(draftAfter, draftBefore, 'the Gmail draft is not edited or deleted');
  assert.equal(mocks.gmail.sent.length, 0, 'nothing is sent');
});

test('sent emails and emails Kartik edited are never rewritten; a company that fails the ICP is skipped with the reason', async () => {
  const { id, email } = await written();
  await query(`UPDATE emails SET body=$2, checker = checker || '{"edited_by_user": true}'::jsonb WHERE id=$1`, [email.id, `${OLD_BODY('Tiffinbox')}\n${sig()}`]);
  assert.deepEqual(await fixCandidates(), [], 'his own edit is not rewritten');
  assert.notEqual((await sendBlocker({ ...(await initial(id)), domain: 'tiffinbox.example' }))?.code, 'rules', 'his edit is not judged by the old-style check');
  await query(`UPDATE emails SET status='sent', send_state='sent', sent_at=now(), checker = checker - 'edited_by_user' WHERE id=$1`, [email.id]);
  await assert.rejects(autoFixEmail(email.id), /unsent/);
  // ICP: a dessert brand with an unsent email is skipped; an approved/edited one is only listed.
  const other = await companyId('ledgerly.example');
  assert.equal(await processCompany(other), 'email_ready');
  await query(`UPDATE companies SET icp = '{"pass": false, "total": 40, "threshold": 65, "skip": {"category": "non_software", "reason": "Looks like not a software business (dessert, desserts)"}, "parts": []}'::jsonb WHERE id=$1`, [other]);
  const out = await skipFailingIcp();
  assert.deepEqual(out.skipped.map((s) => s.company), ['Ledgerly']);
  assert.match(out.skipped[0].reason, /dessert/);
  assert.equal((await query('SELECT stage FROM companies WHERE id=$1', [other])).rows[0].stage, 'skipped');
});

test('Emails tabs and the review queue: To review, Ready after "Save & next", Queued, Sent, Needs fix, Skipped', async () => {
  const { id, email } = await written();
  const other = await companyId('ledgerly.example');
  assert.equal(await processCompany(other), 'email_ready');
  const second = await initial(other);
  let { rows, counts } = await emailList();
  assert.equal(counts.review, 2);
  assert.deepEqual(queueOrder(rows).map((r) => r.id), [email.id, second.id]);

  const server = createApp().listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const login = await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: 'test-password' }) });
    const h = { cookie: login.headers.get('set-cookie').split(';')[0], 'x-requested-with': 'fetch' };
    const post = (u) => fetch(`${base}${u}`, { method: 'POST', headers: h });
    assert.equal((await post(`/api/emails/${email.id}/ready`)).status, 200);
    const q = await (await fetch(`${base}/api/review/queue`, { headers: h })).json();
    assert.deepEqual(q.queue.map((x) => x.id), [second.id]);
    assert.equal(q.send.cap, 25);
    const sent = await (await post(`/api/emails/${second.id}/send`)).json();
    assert.equal(sent.sent, true);
    // A second Send within 4 minutes is queued, with its time.
    const queued = await (await post(`/api/emails/${email.id}/send`)).json();
    assert.equal(queued.queued, true);
    const tabs = await (await fetch(`${base}/api/emails?tab=queued`, { headers: h })).json();
    assert.equal(tabs.counts.sent, 1);
    assert.equal(tabs.counts.queued, 1);
    assert.equal(tabs.rows[0].id, email.id);
    assert.ok(tabs.rows[0].scheduled_at);
    const st = await (await fetch(`${base}/api/emails/state?ids=${email.id},${second.id}`, { headers: h })).json();
    assert.equal(st.states[second.id].status, 'sent');
    assert.equal(st.states[email.id].send_state, 'queued');
    assert.equal((await post(`/api/emails/${email.id}/send/cancel`)).status, 200);
    assert.equal((await post(`/api/companies/${id}/skip`)).status, 200);
    ({ counts } = await emailList());
    assert.equal(counts.skipped, 1);
    assert.equal((await post(`/api/companies/${id}/unskip`)).status, 200);
    ({ counts } = await emailList());
    assert.equal(counts.skipped, 0);
    // No bulk send exists.
    assert.equal((await post('/api/emails/send-all')).status, 404);
    // Pages are served.
    for (const p of ['/review', '/emails']) assert.equal((await fetch(`${base}${p}`, { headers: h })).status, 200);
  } finally {
    server.close();
  }
  ({ rows } = await emailList());
  await query(`UPDATE emails SET body=$2 WHERE id=$1`, [email.id, `${OLD_BODY('Tiffinbox')}\n${sig()}`]);
  ({ rows, counts } = await emailList());
  assert.equal(rows.find((r) => r.id === email.id).tab, 'fix');
  assert.equal(rows.find((r) => r.id === email.id).code, 'rules');
});

// ---------- Adzuna + Jooble
const ADZ = { results: [
  { id: '1', title: 'Backend Developer (Node.js)', company: { display_name: 'Acme Payments' }, location: { display_name: 'Gurgaon, Haryana' }, redirect_url: 'https://www.adzuna.in/land/ad/1', description: 'Node.js, PostgreSQL. 0-2 years.', created: '2026-12-15T10:00:00Z', contract_time: 'full_time' },
  { id: '2', title: 'Senior Staff Engineer', company: { display_name: 'Bigco' }, location: { display_name: 'Bangalore' }, redirect_url: 'https://www.adzuna.in/land/ad/2', description: '12+ years', created: '2026-12-15T10:00:00Z' },
  { id: '3', title: 'No company', company: {}, redirect_url: 'https://www.adzuna.in/land/ad/3' },
] };
const JOO = { totalCount: 2, jobs: [
  { title: 'Backend Developer (Node.js)', company: 'Acme Payments', location: 'Gurgaon, Haryana', link: 'https://jooble.org/desc/9', snippet: 'Node.js, PostgreSQL', updated: '2026-12-16T10:00:00.000' },
  { title: 'Python Developer', company: 'Quillbase', location: 'Noida', link: 'https://jooble.org/desc/10', snippet: 'Python FastAPI, freshers welcome', updated: '2026-12-16T10:00:00.000' },
] };

test('Adzuna and Jooble map to the job model; the same job from both is kept once', () => {
  const a = parseAdzuna(ADZ, 'Gurugram');
  const j = parseJooble(JOO, 'Noida');
  assert.equal(a.length, 2);
  assert.deepEqual(Object.keys(a[0]).sort(), ['company', 'description', 'employmentType', 'isRemote', 'location', 'postedAt', 'source', 'title', 'url'].sort());
  assert.equal(a[0].company, 'Acme Payments');
  assert.equal(j[1].source, 'jooble');
  assert.equal(dedupePosts([...a, ...j]).length, 3);
});

test('without keys both sources are skipped with a note; with keys one daily pass, same filters, keys never in errors', async () => {
  const stats = await discover({ sources: ['apis'] });
  assert.match(stats.apis.adzuna, /Add your Adzuna key/);
  assert.match(stats.apis.jooble, /Add your Jooble key/);
  const keys = { ADZUNA_APP_ID: 'test-id', ADZUNA_APP_KEY: 'secret-adzuna-key', JOOBLE_API_KEY: 'secret-jooble-key' };
  Object.assign(process.env, keys);
  try {
    const table = {};
    // Adzuna answers for Gurgaon only; the other places fail (their errors must not carry the key).
    table[adzunaUrl({ id: 'test-id', key: 'secret-adzuna-key' }, ADZUNA_QUERIES[1])] = { body: ADZ };
    table[`POST ${JOOBLE_BASE}secret-jooble-key ${JOOBLE_QUERIES[2].location}`] = { body: JOO };
    const http = createMockHttp(table);
    useMocks({ http });
    const s1 = await discover({ sources: ['apis'] });
    assert.ok(s1.errors.length > 0);
    for (const e of s1.errors) assert.ok(!/secret-/.test(e), e);
    const { rows: posts } = await query(`SELECT j.title, j.source, c.name, c.stage FROM job_posts j JOIN companies c ON c.id=j.company_id ORDER BY j.id`);
    assert.deepEqual(posts.map((p) => `${p.name}: ${p.title} (${p.source})`), [
      'Acme Payments: Backend Developer (Node.js) (adzuna)',
      'Quillbase: Python Developer (jooble)',
    ], 'the senior role is filtered out and the Jooble copy of the Acme job is dropped');
    assert.ok(posts.every((p) => ['domain_unverified', 'found', 'skipped'].includes(p.stage)), 'parked until the website is confirmed');
    const apiCalls = () => http.calls.filter((c) => /adzuna\.com\/v1|jooble\.org\/api/.test(c)).length;
    const before = apiCalls();
    assert.equal(before, ADZUNA_QUERIES.length + JOOBLE_QUERIES.length);
    const s2 = await discover({ sources: ['apis'] });
    assert.equal(s2.apis.adzuna, 'already ran today');
    assert.equal(s2.apis.jooble, 'already ran today');
    assert.equal(apiCalls(), before, 'one pass a day');
  } finally {
    for (const k of Object.keys(keys)) delete process.env[k];
  }
});

test('send limit shows "N of 25"; Send from the queue is one click per email (no bulk route)', async () => {
  const { email } = await written();
  const out = await requestSend(email.id);
  assert.equal(out.sent, true);
  const { counts } = await emailList();
  assert.equal(counts.sent, 1);
  const { status } = await emailList();
  assert.equal(status.cap, 25);
  assert.equal(status.left, 24);
});
