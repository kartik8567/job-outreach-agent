// The email style: no funding talk, human subjects, 90-140 words, few "I" sentences, one link, the right
// greeting, no repeated openings or subjects, and a resume ordered by the startup's field.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkRules, repeatIssues, openingOf, FUNDING_RE, linksIn } from '../src/pipeline/rules.js';
import { assembleBody, writerBrief, greetingFor } from '../src/pipeline/writer.js';
import { signature, loadProfile } from '../src/lib/profile.js';
import { tailorResume, validateTailored, detectField, fieldText } from '../src/resume/tailor.js';
import { loadBase } from '../src/resume/service.js';

const sig = signature(loadProfile());
const filler = (n) => Array.from({ length: n }, (_, i) => `word${i}`).join(' ');
const body = (text) => assembleBody(text, sig).body;
const rules = (subject, text, extra = {}) => checkRules({ subject, body: body(text), signature: sig, ...extra });
const has = (r, rule) => r.issues.some((i) => i.rule === rule);

test('funding is never mentioned: rounds, raises, investors and amounts are rejected, plain product talk is not', () => {
  for (const s of ['Congrats on the seed round.', 'Great to see you raised $3M.', 'Backed by Accel and your investors.', 'The Series A news was exciting.',
    'Saw the ₹47.65 Cr announcement.', 'Your recent funding will help.', 'After the $3.9 Mn raise.']) {
    assert.ok(has(rules('Your reconciliation engine', `Hi team,\n\n${s} ${filler(100)}.\n\nThanks,`), 'funding'), s);
  }
  for (const s of ['Your app serves 10 million active users.', 'It helps retail investors read stock reports.', 'The checkout flow handles payments.']) {
    assert.ok(!FUNDING_RE.test(s), s);
  }
  assert.ok(has(rules('Congrats on the Series A', `Hi team,\n\n${filler(100)}.\n\nThanks,`), 'funding'), 'subject too');
});

test('subjects read like a person wrote them: no "Application for", "Opportunity", colon templates or emoji', () => {
  const ok = `Hi team,\n\n${filler(100)}.\n\nThanks,`;
  for (const s of ['Application for Backend Developer', 'An opportunity to contribute', 'Backend Developer: Kartik', 'Loved your launch 🚀']) {
    assert.ok(has(rules(s, ok), 'subject'), s);
  }
  for (const s of ['How does AutoMatch handle partial payments?', 'Fixing bad records before they land', 'loved the sandbox demo', 'AutoMatch + a dedupe pipeline']) {
    assert.ok(!has(rules(s, ok), 'subject'), s);
  }
  // The template every early email fell into is rejected outright.
  for (const s of ['Your reconciliation engine and a pipeline I built', 'Your TITAN 30 and a lead pipeline I built', 'AutoMatch and a pipeline I built']) {
    assert.ok(has(rules(s, ok), 'subject'), s);
  }
  // A follow-up keeps "Re: <subject>".
  assert.ok(!has(checkRules({ subject: 'Re: Your reconciliation engine', body: body(`Hi team,\n\n${filler(40)}.\n\nThanks,`), signature: sig, kind: 'followup' }), 'subject'));
});

test('90-140 words; more than three sentences starting with "I" fail; new banned phrases are caught', () => {
  assert.ok(has(rules('Your launch', `Hi team,\n\n${filler(80)}.\n\nThanks,`), 'word_count'));
  assert.ok(has(rules('Your launch', `Hi team,\n\n${filler(150)}.\n\nThanks,`), 'word_count'));
  const many = `Hi team,\n\nI built a CRM. I built a bot. I wrote scrapers. I'd love to help. ${filler(95)}.\n\nThanks,`;
  assert.ok(has(rules('Your launch', many), 'i_sentences'));
  const three = `Hi team,\n\nI built a CRM. I built a bot. Then I wrote scrapers. I'd love to help. ${filler(95)}.\n\nThanks,`;
  assert.ok(!has(rules('Your launch', three), 'i_sentences'));
  for (const p of ['I came across your page', 'I wanted to say hello', 'happy to reach out', 'an innovative product', 'I am excited to apply', 'I\'m thrilled to write', 'passionate about APIs', 'cutting-edge work']) {
    assert.ok(has(rules('Your launch', `Hi team,\n\n${p}. ${filler(100)}.\n\nThanks,`), 'banned_phrase'), p);
  }
});

test('one link at most in the whole email (the GitHub in the signature), and only GitHub or a portfolio', () => {
  assert.deepEqual(linksIn(sig), ['github.com/kartik8567']);
  assert.ok(!has(rules('Your launch', `Hi team,\n\n${filler(100)}.\n\nThanks,`), 'links'));
  const extra = rules('Your launch', `Hi team,\n\nSee https://example.com/demo for more. ${filler(100)}.\n\nThanks,`);
  assert.ok(has(extra, 'links'));
  assert.ok(extra.issues.some((i) => /at most 1/.test(i.detail)));
  assert.ok(extra.issues.some((i) => /Only a GitHub or portfolio link/.test(i.detail)));
  assert.equal(linksIn('mail me at hello@acme.io').length, 0, 'an email address is not a link');
});

test('greeting: "Hi Riya," for a named founder, "Hi <Company> team," otherwise, and the rule holds the writer to it', () => {
  const co = { name: 'Ledgerly' };
  assert.equal(greetingFor(co, { email: 'riya@x.io', name: 'Riya Sharma', contact_type: 'founder' }), 'Hi Riya,');
  assert.equal(greetingFor(co, { email: 'jobs@x.io', name: null, contact_type: 'company', greet_name: 'Arjun Mehta' }), 'Hi Arjun,');
  assert.equal(greetingFor(co, { email: 'jobs@x.io', name: null, contact_type: 'company' }), 'Hi Ledgerly team,');
  const r = rules('Your launch', `Hello there,\n\n${filler(100)}.\n\nThanks,`, { greeting: 'Hi Riya,' });
  assert.ok(has(r, 'greeting'));
  assert.ok(!has(rules('Your launch', `Hi Riya,\n\n${filler(100)}.\n\nThanks,`, { greeting: 'Hi Riya,' }), 'greeting'));
});

test('openings and subjects that repeat recent emails are rejected, even with another company name in them', () => {
  const recent = [{ subject: 'AutoMatch and something I built', opening: 'Ledgerly launched AutoMatch, which reconciles UPI payments against open invoices in real time.', names: ['Ledgerly'] }];
  const same = `Hi Shiplane team,\n\nShiplane launched AutoMatch, which reconciles UPI payments against open invoices in real time. More words follow here.`;
  assert.equal(openingOf(same), 'Shiplane launched AutoMatch, which reconciles UPI payments against open invoices in real time.');
  assert.equal(repeatIssues({ subject: 'Webhook retries caught my eye', text: same }, recent, ['Shiplane']).length, 1);
  assert.equal(repeatIssues({ subject: 'AutoMatch and something I built', text: 'Hi,\n\nSomething else entirely here today.' }, recent, ['Shiplane']).length, 1);
  assert.equal(repeatIssues({ subject: 'Webhook retries caught my eye', text: 'Hi,\n\nShiplane added webhook retries with backoff to its tracking API.' }, recent, ['Shiplane']).length, 0);
  const r = rules('AutoMatch and something I built', `Hi team,\n\n${filler(100)}.\n\nThanks,`, { recent });
  assert.ok(has(r, 'repeat'));
});

test('the writer never sees funding facts from the brief', () => {
  const company = { name: 'Ferrous Labs', funding: { url: 'https://inc42.com/buzz/ferrous-labs-raises-seed/' } };
  const brief = {
    what_they_build: { text: 'Ferrous Labs builds inventory and billing software for steel traders.', source_url: 'https://ferrouslabs.example/about' },
    recent: [{ text: 'Ferrous Labs raised a seed round led by Accel', source_url: 'https://inc42.com/buzz/ferrous-labs-raises-seed/' },
      { text: 'shipped GST e-invoicing for traders', source_url: 'https://ferrouslabs.example/blog/gst' }],
    hooks: [{ hook: 'Seed round relates to the lead pipeline', company_fact: 'raised a seed round', source_url: 'https://inc42.com/buzz/ferrous-labs-raises-seed/', resume_item_id: 'exp0.3' }],
  };
  const w = writerBrief(brief, company);
  assert.deepEqual(w.recent.map((r) => r.text), ['shipped GST e-invoicing for traders']);
  assert.equal(w.hooks.length, 0);
});

test('resume order follows the startup\'s field; only order changes and the truth check still passes', () => {
  const { base } = loadBase();
  const brief = (text, stack = []) => fieldText({ what_they_build: { text }, tech_stack: stack.map((name) => ({ name })) });
  const ai = brief('An AI agent platform with LLM-powered chatbots and RAG over company documents.');
  const fin = brief('UPI payments and invoice reconciliation for finance teams; payouts and billing APIs.');
  const dev = brief('Open-source developer platform: CLI, SDKs and serverless databases for engineering teams.', ['Kubernetes']);
  assert.equal(detectField(ai).key, 'ai');
  assert.equal(detectField(fin).key, 'fintech');
  assert.equal(detectField(dev).key, 'devtools');
  assert.equal(detectField(brief('A dessert brand with outlets in Noida.')), null);

  const a = tailorResume(base, { about: ai });
  assert.equal(a.resume.projects[0].name, 'RAG AI Chatbot');
  assert.equal(a.resume.skills[0].label, 'AI');
  assert.match(a.why, /AI \/ LLM startup, so the RAG chatbot and LLM skills come first/);
  const f = tailorResume(base, { about: fin });
  assert.ok(['Lead Engine and WhatsApp Inbox', 'Sales Desk CRM'].includes(f.resume.projects[0].name), f.resume.projects[0].name);
  assert.match(f.resume.experience[0].bullets[0].text, /Razorpay|lead pipeline|duplicates|webhooks|payments/i);
  assert.match(f.why, /payments and data pipeline work/);
  const d = tailorResume(base, { about: dev });
  assert.equal(d.resume.projects[0].name, 'Sales Desk CRM');
  assert.match(d.why, /Docker, CI and backend work/);
  for (const t of [a, f, d]) assert.deepEqual(validateTailored(base, t.resume), { ok: true, errors: [] });
});

test('the email is in his voice: "your resume is attached" fails, "my resume is attached" passes', () => {
  assert.ok(has(rules('Your launch', `Hi team,\n\nYour resume is attached. ${filler(100)}.\n\nThanks,`), 'voice'));
  assert.ok(!has(rules('Your launch', `Hi team,\n\nMy resume is attached. ${filler(100)}.\n\nThanks,`), 'voice'));
});

test('"react" as a verb is not the React library; React, Express, Spark and Spring still count when capitalised', async () => {
  const { techIn } = await import('../src/pipeline/rules.js');
  assert.deepEqual(techIn('drones that detect and react in real time'), []);
  assert.deepEqual(techIn('a way to express interest'), []);
  assert.deepEqual(techIn('Built with React and Express').sort(), ['express', 'react']);
  assert.ok(techIn('Apache Spark jobs').includes('spark'));
});

test('"raised an early alert" is not funding talk; "raised $3M" and "raised a seed round" are', () => {
  assert.ok(!FUNDING_RE.test('It detected field fires and raised an early alert.'));
  assert.ok(!FUNDING_RE.test('Their design raised the bar for me.'));
  assert.ok(FUNDING_RE.test('Unmannd raised a seed round.'));
  assert.ok(FUNDING_RE.test('They raised from Accel.'));
});

// ---- The proof project, chosen in code; varied subjects; numbers attributed by clause ----
import { chooseProof, proofIssues, fieldScores } from '../src/pipeline/proof.js';
import { profileItems } from '../src/lib/profile.js';
import { groundingIssues } from '../src/pipeline/checker.js';
import { subjectShape, pickSubjectStyle, subjectStyleOf } from '../src/pipeline/rules.js';

const allItems = profileItems(loadProfile());
const TEXTS = {
  ai: 'An AI agents platform: LLM copilots with RAG over company docs and embeddings.',
  drones: 'Autonomous aerial systems for defense, including cUAS interceptors and the TITAN 30 cargo drone.',
  devtools: 'Catches silent breaks in integrations, with distributed workflows, exactly-once writes and API connectors.',
  fintech: 'UPI payments and invoice reconciliation for lending teams; billing and ledgers.',
  none: 'We make handmade shoes.',
};

test('the main example is chosen by what they build: AI -> RAG chatbot, drones -> BlazeEye, devtools -> Sales Desk, fintech -> lead pipeline', () => {
  assert.equal(chooseProof({ text: TEXTS.ai, items: allItems }).primary, 'rag');
  assert.equal(chooseProof({ text: TEXTS.drones, items: allItems }).primary, 'blazeeye');
  assert.equal(chooseProof({ text: TEXTS.devtools, items: allItems }).primary, 'salesdesk');
  const fin = chooseProof({ text: TEXTS.fintech, items: allItems });
  assert.deepEqual([fin.primary, fin.secondary], ['leadpipeline', 'payments']);
  assert.ok(fin.items.every((i) => /lead|Razorpay/i.test(i.text)), 'only the chosen projects reach the writer');
  assert.equal(fieldScores(TEXTS.none).length, 0);
});

test('consecutive emails do not lead with the same project when there is an alternative, and never three in a row', () => {
  // Drones after a BlazeEye email: SignalMind leads instead.
  assert.equal(chooseProof({ text: TEXTS.drones, recent: ['blazeeye'], items: allItems }).primary, 'signalmind');
  // No clear field: rotate, least recently used first.
  const seen = [];
  let recent = [];
  for (let i = 0; i < 6; i++) {
    const c = chooseProof({ text: TEXTS.none, recent, items: allItems });
    seen.push(c.primary);
    recent = [c.primary, ...recent];
  }
  for (let i = 2; i < seen.length; i++) assert.ok(!(seen[i] === seen[i - 1] && seen[i] === seen[i - 2]), seen.join());
  assert.ok(new Set(seen).size >= 3, seen.join());
});

test('the email must lead with the chosen project and not borrow another project or its numbers', () => {
  const rag = chooseProof({ text: TEXTS.ai, items: allItems });
  assert.deepEqual(proofIssues('Hi team,\n\nI built a RAG-based chatbot with hybrid search.\n\nThanks,', rag, allItems), []);
  assert.ok(proofIssues('Hi team,\n\nI built a pipeline that took 1,832 records down to 903.\n\nThanks,', rag, allItems).some((i) => /main example/.test(i.detail)));
  assert.ok(proofIssues('Hi team,\n\nMy RAG chatbot is like my lead pipeline, which took 1,832 records down to 903.\n\nThanks,', rag, allItems).some((i) => /lead pipeline/.test(i.detail)));
});

test('a subject with the same pattern as one of the last ten is rejected; the suggested style rotates', () => {
  assert.equal(subjectShape('Your TITAN 30 and a lead pipeline I built'), subjectShape('Your Stripe sandbox run and a pipeline I built'));
  const recent = [{ subject: 'A question about AutoMatch', opening: '' }];
  assert.ok(rules('A question about Plane Initiatives', `Hi team,\n\n${filler(100)}.\n\nThanks,`, { recent, names: ['Plane'] }).issues.some((i) => i.rule === 'repeat'));
  assert.ok(!rules('How do Initiatives roll up?', `Hi team,\n\n${filler(100)}.\n\nThanks,`, { recent, names: ['Plane'] }).issues.some((i) => i.rule === 'repeat'));
  const subjects = [];
  for (let i = 0; i < 7; i++) {
    const style = pickSubjectStyle(subjects);
    subjects.unshift({ question: 'How does it scale?', statement: 'Fixing bad records before they land', short: 'loved the demo', pairing: 'AutoMatch + a dedupe pipeline' }[style]);
  }
  const styles = subjects.map(subjectStyleOf);
  assert.equal(new Set(styles).size, 4, subjects.join(' | '));
  assert.ok(styles.every((x, i) => i === 0 || x !== styles[i - 1]), 'never the same style twice in a row');
  assert.equal(styles.filter((x) => x === 'pairing').length, 1, 'the feature + mine style only occasionally');
});

test('numbers about their product are not checked against the resume; numbers in his own clauses still are', () => {
  const brief = { what_they_build: { text: 'The TITAN 30 cargo drone carries a 30 kg payload over a 30 km range.', source_url: 'https://unmannd.example' }, recent: [], tech_stack: [], hooks: [], people: [] };
  const profile = loadProfile();
  const titan = 'Hi Unmannd team,\n\nA 30 kg payload and a 30 km range aimed at defense logistics is a hard problem to get right in software, and it is the kind of work I want to be close to.\n\nThanks,';
  assert.deepEqual(groundingIssues({ text: titan, brief, profile, companyName: 'Unmannd' }), []);
  const invented = 'Hi team,\n\nI built a pipeline that handled 30 orders a minute.\n\nThanks,';
  assert.ok(groundingIssues({ text: invented, brief, profile, companyName: 'Unmannd' }).some((i) => i.rule === 'unsupported_number'), 'his own claim with a brief number still fails');
  const carried = 'Hi team,\n\nI built a lead pipeline, cutting 30 records to 903 real people.\n\nThanks,';
  assert.ok(groundingIssues({ text: carried, brief, profile, companyName: 'Unmannd' }).some((i) => i.detail.startsWith('"30"')), 'a clause that carries on from "I built" is his');
});
