// The fact checker must reject invented claims about Kartik or the company, and the writer must
// regenerate once and then flag the email for review.
import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { discover } from '../src/pipeline/discover.js';
import { researchCompany } from '../src/pipeline/research.js';
import { findContact } from '../src/pipeline/contact.js';
import { writeEmail } from '../src/pipeline/writer.js';
import { checkEmail, groundingIssues } from '../src/pipeline/checker.js';
import { loadProfile } from '../src/lib/profile.js';
import { createMockLlm } from '../src/providers/llm/mock.js';
import { resetDb, useMocks, closeDb, query, companyId } from './helpers.js';

after(closeDb);
let id;
let brief;
beforeEach(async () => {
  await resetDb();
  useMocks();
  await discover();
  id = await companyId('ledgerly.example');
  ({ brief } = await researchCompany(id));
  await findContact(id);
});

const company = { name: 'Ledgerly' };

test('the mock writer produces an email that passes every check', async () => {
  const e = await writeEmail(id, { force: true });
  assert.equal(e.needs_review, false, JSON.stringify([e.rules.issues, e.checker.issues]));
  assert.equal(e.rules.passed, true);
  assert.equal(e.checker.passed, true);
  assert.ok(e.checker.claims.length >= 2);
  assert.ok(e.checker.claims.every((c) => c.verified));
  assert.ok(e.rules.words >= 120 && e.rules.words <= 170, `words ${e.rules.words}`);
  assert.ok(!e.body.includes('—'));
});

test('deterministic layer: invented numbers and technologies about Kartik are caught', () => {
  const profile = loadProfile();
  const ok = groundingIssues({ text: 'I built a lead pipeline that removed duplicates, 1,832 records down to 903 real people.', brief, profile, companyName: 'Ledgerly' });
  assert.deepEqual(ok, []);
  const bad = groundingIssues({ text: 'I built a Kafka pipeline that processed 2 million events a day.', brief, profile, companyName: 'Ledgerly' });
  assert.ok(bad.some((i) => i.rule === 'unsupported_tech' && /kafka/.test(i.detail)));
  assert.ok(bad.some((i) => i.rule === 'unsupported_number' && /"2"/.test(i.detail)));
  // A company sentence may use the company's own stack and dates from the brief.
  const theirs = groundingIssues({ text: 'You use Redis queues for statement imports.', brief, profile, companyName: 'Ledgerly' });
  assert.deepEqual(theirs, []);
});

test('LLM layer: claims are verified in code against profile.json and the brief URLs', async () => {
  const llm = createMockLlm();
  llm.run = async (task) => {
    if (task !== 'check_email') throw new Error('unexpected');
    return { json: { claims: [
      { claim: 'Kartik led a team of 12 engineers at Google', about: 'candidate', source_url: null, evidence: 'Led a team of 12 engineers at Google', supported: true, note: null },
      { claim: 'Ledgerly raised a Series C', about: 'company', source_url: 'https://invented.example/news', evidence: null, supported: true, note: null },
      { claim: 'Built a RAG-based AI chatbot', about: 'candidate', source_url: null, evidence: 'Built a RAG-based AI chatbot for the company website using the Claude API.', supported: true, note: null },
    ] }, sources: [], usage: {}, model: 'mock' };
  };
  useMocks({ llm });
  const r = await checkEmail({ companyId: id, company, brief, subject: 'Backend developer', text: 'Hi team,\n\nThanks,', model: 'mock' });
  assert.equal(r.passed, false);
  const byClaim = Object.fromEntries(r.claims.map((c) => [c.claim, c.verified]));
  assert.equal(byClaim['Kartik led a team of 12 engineers at Google'], false, 'evidence is not in profile.json even though the model said supported');
  assert.equal(byClaim['Ledgerly raised a Series C'], false, 'URL is not in the brief');
  assert.equal(byClaim['Built a RAG-based AI chatbot'], true);
});

test('an email with an invented claim is regenerated once, then flagged for review', async () => {
  const llm = createMockLlm();
  const orig = llm.run;
  let writes = 0;
  llm.run = async (task, opts) => {
    const out = await orig(task, opts);
    if (task === 'write_email') {
      writes++;
      out.json.body = out.json.body.replace('\n\nThanks,', ' Before that I built a Kafka pipeline at Google that handled 2 million events a day.\n\nThanks,');
    }
    return out;
  };
  useMocks({ llm });
  const e = await writeEmail(id, { force: true });
  assert.equal(writes, 2, 'regenerated exactly once');
  assert.equal(e.needs_review, true);
  assert.equal(e.checker.passed, false);
  assert.equal(e.checker.attempts, 2);
  assert.ok(e.checker.issues.some((i) => /kafka|"2"|Google/i.test(i.detail)));
  const { rows: [c] } = await query('SELECT stage FROM companies WHERE id=$1', [id]);
  assert.equal(c.stage, 'email_ready');
});

test('a draft that breaks the writing rules is regenerated with the problems listed', async () => {
  const llm = createMockLlm();
  const orig = llm.run;
  const prompts = [];
  llm.run = async (task, opts) => {
    const out = await orig(task, opts);
    if (task === 'write_email') {
      prompts.push(opts.prompt);
      if (prompts.length === 1) out.json.body = out.json.body.replace('Hi ', 'I hope this email finds you well. I am passionate — truly! Hi ');
    }
    return out;
  };
  useMocks({ llm });
  const e = await writeEmail(id, { force: true });
  assert.equal(prompts.length, 2);
  assert.match(prompts[1], /failed these checks/);
  assert.match(prompts[1], /passionate/);
  assert.equal(e.needs_review, false);
  assert.equal(e.rules.passed, true);
});
