// The fact checker must reject invented claims about Kartik or the company, and the writer must
// regenerate once and then flag the email for review.
import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { discover } from '../src/pipeline/discover.js';
import { researchCompany } from '../src/pipeline/research.js';
import { findContact } from '../src/pipeline/contact.js';
import { writeEmail, recheckEmail } from '../src/pipeline/writer.js';
import { checkEmail, groundingIssues, verifyClaims, briefSourceSet } from '../src/pipeline/checker.js';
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
  assert.ok(e.rules.words >= 90 && e.rules.words <= 140, `words ${e.rules.words}`);
  assert.ok(!e.body.includes('—'));
  assert.doesNotMatch(`${e.subject}\n${e.body}`, /fund|raise|round|investor/i, 'funding is never mentioned');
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

// ---- Facts vs opinions. Only facts are checked; the sender's interest, comfort or fit never flags an email.
const profileText = () => {
  const p = loadProfile();
  return { salesDesk: p.projects.find((x) => /Sales Desk/.test(x.name)).bullets[0], edu: `${p.education.degree}, ${p.education.years}` };
};
const briefUrl = () => brief.what_they_build.source_url;
const run = (claims) => verifyClaims(claims, { profile: loadProfile(), sources: briefSourceSet(brief), now: new Date('2026-12-18T00:00:00Z') });
const flagged = (r) => r.claims.filter((c) => !c.verified).map((c) => c.claim);

test('opinions and self-assessments are not judged, even when the checker marks them unsupported', () => {
  const { edu } = profileText();
  const r = run([
    { claim: 'The sender is comfortable with the scoring side of things.', kind: 'opinion', about: 'candidate', source_url: null, evidence: null, supported: false, note: 'self-assessed skill' },
    // Mislabelled as a fact: the wording is still subjective and names no technology or number.
    { claim: 'The distributed backend work you describe is familiar ground.', kind: 'fact', about: 'candidate', source_url: null, evidence: null, supported: false, note: 'opinion about familiarity' },
    { claim: 'Sender is a candidate for the backend role and has a resume attached.', kind: 'fact', about: 'candidate', source_url: null, evidence: null, supported: true, note: null },
    { claim: 'The sender is a fresher software engineer.', kind: 'fact', about: 'candidate', source_url: null, evidence: `${edu}; Full-Stack Developer at 360 Digital Transformation`, supported: false, note: 'resume does not use the word fresher' },
    { claim: 'The sender graduated in 2026.', kind: 'fact', about: 'candidate', source_url: null, evidence: null, supported: false, note: null },
  ]);
  assert.deepEqual(flagged(r), []);
  assert.equal(r.opinions.length, 3);
  assert.ok(r.claims.every((c) => c.kind === 'fact' && c.verified), 'fresher / graduated 2026 is supported by the 2026 degree');
});

test('real errors still flag: TypeScript not in the project stack, a wrong job title, funding of a same-name company', () => {
  const { salesDesk } = profileText();
  const ts = 'The sender built the production backend for Sales Desk CRM on TypeScript, Node.js and PostgreSQL.';
  // Even when the checker wrongly says supported, code sees TypeScript is not in the Sales Desk entry it quoted.
  const lenient = run([{ claim: ts, kind: 'fact', about: 'candidate', source_url: null, evidence: salesDesk, supported: true, note: null }]);
  assert.deepEqual(flagged(lenient), [ts]);
  assert.match(lenient.claims[0].why, /typescript is not in the resume entry/);
  const strict = run([{ claim: ts, kind: 'fact', about: 'candidate', source_url: null, evidence: salesDesk, supported: false, note: 'Sales Desk stack has no TypeScript' }]);
  assert.deepEqual(flagged(strict), [ts]);
  // A technology makes it a checkable fact even if the checker calls it an opinion.
  assert.deepEqual(flagged(run([{ claim: 'I am comfortable with TypeScript from building Sales Desk', kind: 'opinion', about: 'candidate', source_url: null, evidence: salesDesk, supported: true, note: null }])).length, 1);

  const title = 'Ledgerly has an open Senior Platform Engineer role.';
  for (const kind of ['fact', 'opinion']) {
    const r = run([{ claim: title, kind, about: 'company', source_url: briefUrl(), evidence: null, supported: false, note: 'the job post is for a Backend Engineer' }]);
    assert.deepEqual(flagged(r), [title], `job title mismatch, labelled ${kind}`);
  }
  const funding = 'Ledgerly raised a Series A led by Accel.';
  for (const kind of ['fact', 'opinion']) {
    const r = run([{ claim: funding, kind, about: 'company', source_url: briefUrl(), evidence: null, supported: false, note: 'the article is about a different company also called Ledgerly' }]);
    assert.deepEqual(flagged(r), [funding], `funding of a same-name company, labelled ${kind}`);
  }
  assert.deepEqual(flagged(run([{ claim: funding, kind: 'fact', about: 'company', source_url: 'https://other-ledgerly.example/news', evidence: null, supported: true, note: null }])), [funding], 'source not in the brief');
});

test('evidence quoted with labels or split across one entry still counts; invented evidence does not', () => {
  const p = loadProfile();
  const rag = p.projects.find((x) => /RAG/.test(x.name));
  const ok = run([
    { claim: 'The sender built a RAG chatbot with answers that cite their sources.', kind: 'fact', about: 'candidate', source_url: null, evidence: `${rag.name} project: "${rag.bullets[0].split(',')[0]}"`, supported: true, note: null },
    { claim: 'The sender built a RAG chatbot on Node.js and pgvector.', kind: 'fact', about: 'candidate', source_url: null, evidence: `${rag.bullets[0]} | stack: ${rag.stack.join(', ')}`, supported: true, note: null },
  ]);
  assert.deepEqual(flagged(ok), []);
  const bad = run([{ claim: 'The sender built a Kafka pipeline.', kind: 'fact', about: 'candidate', source_url: null, evidence: 'Built a Kafka pipeline that processed 2 million events a day.', supported: true, note: null }]);
  assert.equal(flagged(bad).length, 1);
});

test('a draft whose only unsupported items are opinions is not held for review', async () => {
  const llm = createMockLlm();
  const orig = llm.run;
  let checks = 0;
  llm.run = async (task, opts) => {
    const out = await orig(task, opts);
    if (task === 'check_email') {
      checks++;
      out.json.claims.push(
        { claim: 'The sender is comfortable with the scoring side of things.', kind: 'opinion', about: 'candidate', source_url: null, evidence: null, supported: false, note: null },
        { claim: 'The distributed backend work you describe is familiar ground.', kind: 'fact', about: 'candidate', source_url: null, evidence: null, supported: false, note: null },
      );
    }
    return out;
  };
  useMocks({ llm });
  const e = await writeEmail(id, { force: true });
  assert.equal(checks, 1, 'passed first time, no regenerate');
  assert.equal(e.needs_review, false, JSON.stringify(e.checker.issues));
  assert.ok(e.checker.opinions.length >= 2);
});

test('recheck: re-runs only the checker on a held email and clears it when only opinions were flagged', async () => {
  const e = await writeEmail(id, { force: true });
  const stale = { ...e.checker, passed: false, issues: [{ rule: 'unsupported_candidate_claim', detail: '"The sender is comfortable with the scoring side of things.": self-assessed' }] };
  await query('UPDATE emails SET needs_review=true, checker=$2 WHERE id=$1', [e.id, stale]);
  const { llm } = useMocks();
  const usageBefore = (await query("SELECT count(*)::int AS n FROM api_usage WHERE stage='checker'")).rows[0].n;
  const out = await recheckEmail(e.id);
  assert.deepEqual(llm.calls.map((c) => c.task), ['check_email'], 'no research, no writing');
  assert.equal(out.needs_review, false);
  assert.equal(out.body, e.body, 'body unchanged');
  assert.equal(out.checker.rechecked, true);
  assert.equal((await query("SELECT count(*)::int AS n FROM api_usage WHERE stage='checker'")).rows[0].n, usageBefore + 1, 'usage recorded');
  assert.equal((await query("SELECT count(*)::int AS n FROM events WHERE kind='email_rechecked'")).rows[0].n, 1);
});

test('the ask is context even when the role title names a technology; a real claim beside it is still a fact', () => {
  const r = run([
    { claim: 'The sender wants to join the team as a Software Engineer, Backend (Node.js).', kind: 'fact', about: 'candidate', source_url: null, evidence: null, supported: false, note: null },
    { claim: 'I would like to join as a backend engineer, having built a Kafka pipeline.', kind: 'opinion', about: 'candidate', source_url: null, evidence: null, supported: true, note: null },
  ]);
  assert.equal(r.opinions.length, 1);
  assert.deepEqual(flagged(r), ['I would like to join as a backend engineer, having built a Kafka pipeline.']);
});

test('a supported claim about the round with no URL is tied to the funding article only when it is a brief source', () => {
  const claim = { claim: 'Congratulations on the seed round.', kind: 'fact', about: 'company', source_url: null, evidence: null, supported: true, note: null };
  const verify = (c, fundingUrl) => verifyClaims([c], { profile: loadProfile(), sources: briefSourceSet(brief), fundingUrl });
  assert.equal(verify(claim, briefUrl()).claims[0].verified, true);
  assert.equal(verify(claim, 'https://not-in-brief.example/round').claims[0].verified, false);
  assert.equal(verify({ ...claim, supported: false, note: 'different company with the same name' }, briefUrl()).claims[0].verified, false);
  assert.equal(verify({ ...claim, claim: 'They launched a new product.' }, briefUrl()).claims[0].verified, false, 'only claims about the round');
});

test('subjective lines about the company are opinions even when they name its products; stack entries count as evidence', () => {
  const r = run([
    { claim: 'A platform that measures how ChatGPT, Claude and Gemini describe a brand is a problem I find genuinely interesting.', kind: 'fact', about: 'company', source_url: null, evidence: null, supported: true, note: null },
    { claim: 'The WhatsApp inbox fits frequent drop announcements.', kind: 'fact', about: 'company', source_url: null, evidence: null, supported: true, note: null },
    { claim: 'BlazeEye, the fire detection project, uses OpenCV.', kind: 'fact', about: 'candidate', source_url: null, evidence: '["Python","OpenCV"]', supported: true, note: null },
  ]);
  assert.equal(r.opinions.length, 2);
  assert.deepEqual(flagged(r), []);
  // A company fact with no subjective wording still needs its source.
  assert.equal(flagged(run([{ claim: 'Ledgerly is hiring backend engineers in Noida.', kind: 'fact', about: 'company', source_url: null, evidence: null, supported: true, note: null }])).length, 1);
});

test('the job post the email answers is a source the checker can cite for the role title', async () => {
  const { rows: [post] } = await query('SELECT url, title FROM job_posts WHERE company_id=$1 ORDER BY created_at LIMIT 1', [id]);
  const llm = createMockLlm();
  let prompt = '';
  llm.run = async (task, opts) => {
    prompt = opts.prompt;
    return { json: { claims: [{ claim: `Ledgerly has an open ${post.title} role.`, kind: 'fact', about: 'company', source_url: post.url, evidence: null, supported: true, note: null }] }, sources: [], usage: {}, model: 'mock' };
  };
  useMocks({ llm });
  const withPost = await checkEmail({ companyId: id, company, brief, subject: 'Backend developer', text: 'Hi team,\n\nThanks,', jobPost: post, model: 'mock' });
  assert.match(prompt, new RegExp(`Job post title: ${post.title.replace(/[()]/g, '.')}`));
  assert.equal(withPost.passed, true, JSON.stringify(withPost.issues));
});

test('a new email does not reuse the opening or subject of a recent one (the writer is told, and the rule checks)', async () => {
  const first = await writeEmail(id, { force: true });
  const { rows: [other] } = await query(`INSERT INTO companies(name, domain, stage) VALUES ('Othercorp', 'othercorp.example', 'email_ready') RETURNING id`);
  await query(`INSERT INTO emails(company_id, kind, to_email, subject, body) VALUES ($1, 'initial', 'jobs@othercorp.example', $2, $3)`, [other.id, first.subject, first.body]);
  const second = await writeEmail(id, { force: true });
  assert.notEqual(second.subject, first.subject);
  assert.notEqual(second.body.split('\n')[2], first.body.split('\n')[2]);
  assert.equal(second.needs_review, false, JSON.stringify(second.rules.issues));
});

test('the stored email records the project it leads with, and leads with it', async () => {
  const e = await writeEmail(id, { force: true });
  const { rows: [row] } = await query('SELECT proof_key, proof FROM emails WHERE id=$1', [e.id]);
  assert.ok(row.proof_key, 'proof_key stored');
  assert.ok(row.proof.reason && row.proof.subject_style);
  assert.ok(!e.rules.issues.some((i) => i.rule === 'proof'), JSON.stringify(e.rules.issues));
});

test('the number in an employer name ("360 Digital Transformation") is not an unsupported number', async () => {
  const { verifyClaims } = await import('../src/pipeline/checker.js');
  const { loadProfile } = await import('../src/lib/profile.js');
  const profile = loadProfile();
  const { claims } = verifyClaims([{ about: 'candidate', kind: 'fact', claim: 'At 360 Digital Transformation he moved Sales Desk onto a production backend.', supported: true,
    evidence: 'Moved the Sales Desk app to a production backend' }], { profile, sources: new Set() });
  assert.ok(claims.every((c) => c.verified), JSON.stringify(claims));
});
