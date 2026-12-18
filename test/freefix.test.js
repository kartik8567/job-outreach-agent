// Free fixes: code repairs with no model call, applied right after the writer answers and behind the Fix button.
// A paid rewrite is only offered when a fact problem is left. Mock providers only: no live model or API calls.
import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { codeFix, fixSubject, attributionFix, attributionMap, resolveStoredClaims, unsupportedInSentence, groundingText, parseEmail } from '../src/pipeline/freefix.js';
import { checkRules, splitSignature, wordCount, BODY_MAX_WORDS } from '../src/pipeline/rules.js';
import { signature, loadProfile } from '../src/lib/profile.js';
import { discover } from '../src/pipeline/discover.js';
import { processCompany } from '../src/pipeline/run.js';
import { writeEmail, lengthLine } from '../src/pipeline/writer.js';
import { freeFixEmail, fixPlan, autoFixEmail } from '../src/pipeline/autofix.js';
import { sendView, sendStatus } from '../src/pipeline/send.js';
import { resetDb, useMocks, closeDb, query, companyId } from './helpers.js';

after(closeDb);
let mocks;
beforeEach(async () => {
  await resetDb();
  mocks = useMocks();
});

const profile = () => loadProfile();
const sig = () => signature(profile());
const mail = (paras, { ps = null, greeting = 'Hi Hevo Data team,', sigBlock = null } = {}) =>
  `${greeting}\n\n${paras.join('\n\n')}\n\nThanks,\n${sigBlock || sig()}${ps ? `\n\nP.S. ${ps}` : ''}`;
const words = (body) => wordCount(splitSignature(body, sig()));

const HOOK = 'Your PostgreSQL to Snowflake column-rename guide is the kind of detail only people who have shipped pipelines notice.';
const PROOF = "At 360 Digital Transformation I built a lead pipeline that took 1,832 records down to 903 real people, and it's still running.";
const ASK = "I'd love to be part of the team. Could we do a 15-minute call this week? My resume is attached.";
const HEVO_BRIEF = {
  what_they_build: { text: 'A no-code data pipeline platform with 350+ pre-built connectors and replication from MySQL and PostgreSQL.', source_url: 'https://hevodata.com' },
  who_for: { text: 'Over 2,000 customer companies.', source_url: 'https://hevodata.com' },
  recent: [{ date: '2026-12-17', text: 'Published a column-rename guide for PostgreSQL to Snowflake pipelines on the engineering blog.', source_url: 'https://hevodata.com/engineering' }],
  tech_stack: [{ name: 'CI/CD', source_url: 'https://hevodata.com' }],
  hooks: [{ hook: 'x', company_fact: 'Pipeline management is exposed through APIs and deployed with CI/CD.', source_url: 'https://hevodata.com', resume_item_id: 'proj0.0' }],
  people: [],
};

test('over 140 words: the P.S. goes first, then the 30-day plan line, then the longest filler; hook, proof and ask stay', () => {
  const filler = 'Teams that move data between many systems usually find that small schema changes ripple out into dashboards, alerts and reports in ways that are hard to trace back later, and the cost of each one keeps growing as more customers connect new sources every single week.';
  const plan = "In my first 30 days I'd write a schema-diff check for renames and wire it into the deploy pipeline so nothing slips through.";
  const ps = 'A short changelog page for each connector could help teams see renames before they land in their warehouse.';
  const body = mail([HOOK, `${PROOF} ${filler}`, plan, ASK], { ps });
  assert.ok(words(body) > BODY_MAX_WORDS, `fixture is long (${words(body)})`);
  const out = codeFix({ subject: 'renames before the warehouse', body, signature: sig(), brief: HEVO_BRIEF, profile: profile(), companyName: 'Hevo Data' });
  assert.ok(words(out.body) <= BODY_MAX_WORDS, `${words(out.body)} words`);
  assert.ok(!/P\.S\./.test(out.body), 'P.S. dropped first');
  assert.ok(out.body.includes(HOOK) && out.body.includes('1,832') && out.body.includes('15-minute call'), 'hook, proof and ask kept');
  assert.equal(out.changes.some((c) => /P\.S\./.test(c)), true);
  // Just over with a P.S.: only the P.S. goes, the plan line stays.
  const short = mail([HOOK, PROOF, plan, ASK], { ps: `${ps} ${ps} ${ps}` });
  assert.ok(words(short) > BODY_MAX_WORDS);
  const out2 = codeFix({ subject: 'renames before the warehouse', body: short, signature: sig(), profile: profile() });
  assert.match(out2.body, /first 30 days/);
  assert.ok(!/P\.S\./.test(out2.body));
});

test('under 100 words is left alone and flagged (code never pads an email)', () => {
  const body = mail([HOOK, PROOF, ASK]);
  const out = codeFix({ subject: 'renames before the warehouse', body, signature: sig(), profile: profile() });
  assert.equal(out.body.includes(HOOK), true);
  assert.ok(out.rules.issues.some((i) => i.rule === 'word_count' && /minimum/.test(i.detail)));
});

test('subject: no colon, at most 6 words; a question keeps its question mark', () => {
  assert.equal(fixSubject('Hevo: schema renames before the warehouse breaks'), 'schema renames before the warehouse breaks');
  assert.equal(fixSubject('How do you keep offline installs in sync across every device?'), 'How do you keep offline installs?');
  assert.equal(fixSubject('loved the sandbox demo'), 'loved the sandbox demo');
  const r = checkRules({ subject: fixSubject('Your schema change guides and the backend I built for Sales Desk'), body: mail([HOOK]), signature: sig() });
  assert.ok(!r.issues.some((i) => i.rule === 'subject'), JSON.stringify(r.issues));
});

test('links: an old signature with LinkedIn is replaced and a body link is dropped; only the GitHub link is left', () => {
  const old = 'Kartik Kuhar\nlinkedin.com/in/kartik-kuhar\ngithub.com/kartik8567\n+91 90000 00000';
  const body = mail([HOOK, `${PROOF} You can see it at https://example.com/demo for yourself.`, ASK], { sigBlock: old });
  assert.ok(checkRules({ subject: 's', body, signature: sig() }).issues.some((i) => i.rule === 'links'));
  const out = codeFix({ subject: 'renames before the warehouse', body, signature: sig(), profile: profile() });
  assert.ok(!/linkedin|example\.com/.test(out.body), out.body);
  assert.ok(out.body.endsWith(sig()));
  assert.ok(!out.rules.issues.some((i) => i.rule === 'links'), JSON.stringify(out.rules.issues));
});

test('dashes become commas, markdown and bullets become plain sentences, funding sentences are dropped', () => {
  const body = mail([
    `${HOOK} It's **really** clear — and useful.`,
    'What I would bring:\n- a lead pipeline that took 1,832 records down to 903\n- nightly reports for the sales team',
    'Congrats on the $3M seed round led by Accel.',
    ASK,
  ]);
  const out = codeFix({ subject: 'renames before the warehouse', body, signature: sig(), profile: profile() });
  assert.ok(!/[—–*]/.test(out.body), out.body);
  assert.ok(!/^\s*-\s/m.test(out.body));
  assert.ok(!/seed|Accel|\$3M/.test(out.body));
  for (const rule of ['em_dash', 'markdown', 'bullets', 'funding']) assert.ok(!out.rules.issues.some((i) => i.rule === rule), rule);
});

test('contractions: safe pairs only, and only when the email has none', () => {
  const body = mail(['I am impressed by the column-rename guide. It is clear what it is.', 'I would like to help. I have built a lead pipeline that took 1,832 records down to 903.', 'Could we do a 15-minute call this week? My resume is attached.']);
  const out = codeFix({ subject: 'renames before the warehouse', body, signature: sig(), profile: profile() });
  assert.match(out.body, /I'm impressed/);
  assert.match(out.body, /It's clear what it is\./, 'never at the end of a clause');
  assert.match(out.body, /I'd like to help\. I've built/);
  assert.ok(!out.rules.issues.some((i) => i.rule === 'contractions'));
});

test('no short sentence: the longest one is split at ", and" when both halves stand on their own', () => {
  const long = 'Every rename in a source table has to reach the warehouse before the morning reports run for the whole company';
  const body = mail([`${long}, and that is hard.`, 'The lead pipeline I built took 1,832 records down to 903 people across forms and ads and chats.', 'I would love to join the team and talk about it on a fifteen minute call this week sometime soon. My resume is attached.']);
  const before = checkRules({ subject: 's', body, signature: sig() });
  assert.ok(before.issues.some((i) => i.rule === 'punchy'));
  const out = codeFix({ subject: 'renames before the warehouse', body, signature: sig(), profile: profile() });
  assert.match(out.body, /company\. That's hard\./);
  assert.ok(!out.rules.issues.some((i) => i.rule === 'punchy'));
});

test('attribution: a project put under a job is moved back ("In my Sales Desk CRM project, ...") without a model call', () => {
  const owners = attributionMap(profile());
  const hevo = 'At 360 Digital Transformation I moved Sales Desk to a production backend with an Express API, PostgreSQL migrations, a separate worker for scheduled jobs and GitHub Actions CI.';
  const a = attributionFix(hevo, owners);
  assert.equal(a.text, 'In my Sales Desk CRM project, I moved Sales Desk to a production backend with an Express API, PostgreSQL migrations, a separate worker for scheduled jobs and GitHub Actions CI.');
  // Mixed: the job's real chatbot keeps its number, the project's hybrid search and evaluation script are removed.
  const plutas = 'My RAG chatbot at 360 Digital Transformation searches a knowledge base of 5,000+ text chunks using hybrid search, and an evaluation script measures its retrieval accuracy.';
  const b = attributionFix(plutas, owners);
  assert.equal(b.text, 'My RAG chatbot at 360 Digital Transformation searches a knowledge base of 5,000+ text chunks.');
  // Correct attributions are left alone.
  assert.equal(attributionFix(PROOF, owners), null);
  assert.equal(attributionFix('In my RAG AI Chatbot project, I added hybrid search and an evaluation script.', owners), null);
});

test('company facts: a sentence about them with a name or number that is not in the brief is dropped', () => {
  const allowed = groundingText({ brief: HEVO_BRIEF, profile: profile(), companyName: 'Hevo Data' });
  assert.deepEqual(unsupportedInSentence(HOOK, allowed), []);
  assert.deepEqual(unsupportedInSentence('Your Databricks connector now serves 4,500 teams.', allowed).sort(), ['4500', 'Databricks'].sort());
  assert.deepEqual(unsupportedInSentence("Hevo's API-driven, CI/CD-deployed pipelines fit that kind of work well.", allowed), []);
  const body = mail([HOOK, 'Your Databricks connector now serves 4,500 teams.', PROOF, ASK]);
  const out = codeFix({ subject: 'renames before the warehouse', body, signature: sig(), brief: HEVO_BRIEF, profile: profile(), companyName: 'Hevo Data' });
  assert.ok(!/Databricks/.test(out.body));
  assert.ok(out.body.includes(HOOK));
});

test('stored fact check after a free fix: a brief-backed company claim and a repaired attribution are cleared; a real error stays', () => {
  const oldBody = mail([HOOK, 'At 360 Digital Transformation I moved Sales Desk to a production backend with an Express API and a separate worker for scheduled jobs.', 'I also know TypeScript well from Sales Desk.', ASK]);
  const fixed = codeFix({ subject: 's', body: oldBody, signature: sig(), brief: HEVO_BRIEF, profile: profile(), companyName: 'Hevo Data' });
  const checker = {
    passed: false,
    claims: [
      { about: 'company', kind: 'fact', claim: HOOK, verified: false, why: 'no source URL from the brief' },
      { about: 'candidate', kind: 'fact', claim: 'The sender moved Sales Desk to a production backend while working at 360 Digital Transformation.', verified: false, why: 'employer link wrong' },
      { about: 'candidate', kind: 'fact', claim: 'The sender knows TypeScript from Sales Desk.', verified: false, why: 'typescript is not in the resume entry quoted as evidence' },
    ],
    issues: [],
  };
  const out = resolveStoredClaims(checker, { oldText: splitSignature(oldBody, sig()), newText: splitSignature(fixed.body, sig()), brief: HEVO_BRIEF, profile: profile() });
  assert.equal(out.resolved.length, 2, JSON.stringify(out.resolved));
  assert.equal(out.issues.length, 1);
  assert.match(out.issues[0].detail, /TypeScript/);
});

test('the writer never saves an email over 140 words: code trims it after the model answers', async () => {
  await discover();
  const id = await companyId('tiffinbox.example');
  const orig = mocks.llm.run.bind(mocks.llm);
  mocks.llm.run = async (task, opts) => {
    const out = await orig(task, opts);
    if (task !== 'write_email') return out;
    const padded = out.json.body.replace(/\n\nThanks,/, `\n\nTeams that grow quickly usually find that small changes ripple into many places at once, and keeping every part in step takes real care and steady habits over many months of work.\n\nThanks,`);
    return { ...out, json: { ...out.json, body: `${padded}\nP.S. One more small idea for the team that is long enough to push the email over the limit by itself today.` } };
  };
  assert.equal(await processCompany(id), 'email_ready');
  const { rows: [e] } = await query(`SELECT * FROM emails WHERE company_id=$1 AND kind='initial'`, [id]);
  assert.ok(words(e.body) <= BODY_MAX_WORDS, `${words(e.body)} words saved`);
  assert.ok(Array.isArray(e.checker.free_fixes) && e.checker.free_fixes.length > 0, 'the free fixes are recorded');
  assert.match(lengthLine({ plan: true, ps: true }), /85 to 100/);
  assert.match(lengthLine({}), /110 to 130/);
});

test('Fix button: "free" when code can fix it (no model call); a paid rewrite only for a fact problem, with the reason', async () => {
  await discover();
  const id = await companyId('tiffinbox.example');
  assert.equal(await processCompany(id), 'email_ready');
  const { rows: [e0] } = await query(`SELECT * FROM emails WHERE company_id=$1 AND kind='initial'`, [id]);
  // A format problem (colon in the subject, em dash): Fix (free), no paid option.
  await query('UPDATE emails SET subject=$2, body=replace(body, $3, $4) WHERE id=$1', [e0.id, 'Tiffinbox: how do you plan menus', 'Thanks,', 'It reads well — and it shows.\n\nThanks,']);
  let e = (await query('SELECT * FROM emails WHERE id=$1', [e0.id])).rows[0];
  let v = await sendView({ ...e, domain: 'tiffinbox.example' }, await sendStatus());
  assert.equal(v.code, 'rules');
  assert.equal(v.fix.free, true);
  assert.equal(v.fix.paid, false);
  const calls = mocks.llm.calls.length;
  const free = await freeFixEmail(e0.id);
  assert.equal(mocks.llm.calls.length, calls, 'no model call');
  assert.equal(free.changed, true);
  assert.equal(free.email.subject, 'how do you plan menus');
  await assert.rejects(autoFixEmail(e0.id), /No fact problem/);
  // A fact problem the free fix cannot repair (TypeScript not on the resume): a paid rewrite is offered with the reason.
  await query(`UPDATE emails SET needs_review=true, checker=$2 WHERE id=$1`, [e0.id, {
    passed: false, claims: [{ about: 'candidate', kind: 'fact', claim: 'The sender built Sales Desk in TypeScript.', verified: false, why: 'typescript is not in the resume entry quoted as evidence' }],
    issues: [{ rule: 'unsupported_candidate_claim', detail: '"The sender built Sales Desk in TypeScript.": typescript is not in the resume entry quoted as evidence' }],
  }]);
  e = (await query('SELECT * FROM emails WHERE id=$1', [e0.id])).rows[0];
  const plan = await fixPlan(e);
  assert.equal(plan.paid, true);
  assert.match(plan.paidReason, /TypeScript/);
  assert.ok(plan.inr > 0);
  const before = mocks.llm.calls.length;
  await autoFixEmail(e0.id, { maxAttempts: 1 });
  assert.equal(mocks.llm.calls.length - before, 2, 'one writer and one checker call');
});

test('parseEmail keeps a P.S. that comes after the signature and reads bullet lines as sentences', () => {
  const p = parseEmail(mail(['One.', '- two\n- three'], { ps: 'An idea.' }));
  assert.equal(p.ps, 'An idea.');
  assert.deepEqual(p.paragraphs[1], ['Two.', 'Three.']);
});
