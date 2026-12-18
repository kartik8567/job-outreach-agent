// Writer rules (pure, no database): word count, banned words, em dash, exclamations, bullets, subject.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkRules, wordCount, techIn, numbersIn } from '../src/pipeline/rules.js';
import { assembleBody } from '../src/pipeline/writer.js';
import { signature, loadProfile } from '../src/lib/profile.js';

const sig = signature(loadProfile());
const filler = (n) => Array.from({ length: n }, (_, i) => `word${i}`).join(' ');
const body = (text) => assembleBody(text, sig).body;
const good = `Hi Ledgerly team,\n\nAutoMatch reconciling UPI payments against open invoices in real time is a genuinely useful thing to get right, because small shops can't wait for a month-end report to know who paid. The partial-payment case got me.\n\nIf you need someone on the software side, I'd love to help with the backend around it. At my last internship I built a lead pipeline that removed duplicate records and rebuilt the daily call list every 15 minutes, so messy records that need matching are familiar work for me. It's the part of backend work I enjoy most.\n\nI'd really like to be part of the team. Could we do a 15-minute call this week? My resume is attached.\n\nThanks,`;

test('a clean body in the house style passes', () => {
  const r = checkRules({ subject: 'How does AutoMatch handle partial payments?', body: body(good), signature: sig });
  assert.equal(r.passed, true, JSON.stringify(r.issues));
  assert.ok(r.words >= 90 && r.words <= 140);
});

test('word count is enforced on what the model wrote, not the signature', () => {
  const short = checkRules({ subject: 'Backend developer', body: body(`Hi team,\n\n${filler(60)}.\n\nThanks,`), signature: sig });
  assert.ok(short.issues.some((i) => i.rule === 'word_count' && /minimum/.test(i.detail)));
  const long = checkRules({ subject: 'Backend developer', body: body(`Hi team,\n\n${filler(160)}.\n\nThanks,`), signature: sig });
  assert.ok(long.issues.some((i) => i.rule === 'word_count' && /maximum/.test(i.detail)));
  assert.equal(wordCount(sig) > 3, true);
});

test('banned phrases are caught, case-insensitively', () => {
  for (const phrase of ['I hope this email finds you well', 'I am Passionate about APIs', 'we can leverage this', 'real synergy', 'let me delve into', 'I want to support you']) {
    const r = checkRules({ subject: 'Backend developer', body: body(`Hi team,\n\n${phrase}. ${filler(100)}.\n\nThanks,`), signature: sig });
    assert.ok(r.issues.some((i) => i.rule === 'banned_phrase'), `not caught: ${phrase}`);
  }
});

test('em dashes are rejected in body and subject; the en dash in the subject format is allowed', () => {
  const r1 = checkRules({ subject: 'Backend developer', body: body(`Hi team,\n\nI built it — fast. ${filler(100)}.\n\nThanks,`), signature: sig });
  assert.ok(r1.issues.some((i) => i.rule === 'em_dash'));
  const r2 = checkRules({ subject: 'Backend developer — Kartik', body: body(good), signature: sig });
  assert.ok(r2.issues.some((i) => i.rule === 'em_dash'));
  const r3 = checkRules({ subject: 'Backend developer – Kartik', body: body(good), signature: sig });
  assert.ok(!r3.issues.some((i) => i.rule === 'em_dash'));
});

test('at most one exclamation mark, no bullet lists, no placeholders', () => {
  const bang = checkRules({ subject: 'Backend developer', body: body(`Hi team!\n\nGreat work! ${filler(100)}.\n\nThanks,`), signature: sig });
  assert.ok(bang.issues.some((i) => i.rule === 'exclamation'));
  const one = checkRules({ subject: 'Backend developer', body: body(`Hi team,\n\nGreat work! ${filler(100)}.\n\nThanks,`), signature: sig });
  assert.ok(!one.issues.some((i) => i.rule === 'exclamation'));
  const bullets = checkRules({ subject: 'Backend developer', body: body(`Hi team,\n\n${filler(100)}\n- built a CRM\n- built a bot\n\nThanks,`), signature: sig });
  assert.ok(bullets.issues.some((i) => i.rule === 'bullets'));
  const ph = checkRules({ subject: 'Backend developer at [Company Name]', body: body(good), signature: sig });
  assert.ok(ph.issues.some((i) => i.rule === 'placeholder'));
});

test('clickbait or shouty subjects are rejected', () => {
  for (const s of ['URGENT: hire me', 'Quick question', 'BACKEND DEVELOPER KARTIK', 'Hire me!']) {
    const r = checkRules({ subject: s, body: body(good), signature: sig });
    assert.ok(r.issues.some((i) => i.rule === 'subject'), s);
  }
});

test('assembleBody drops any name the model wrote after the sign-off and appends the real signature', () => {
  const out = assembleBody('Hi team,\n\nHello there.\n\nThanks,\nKartik\nlinkedin.com/in/someone-else', sig);
  assert.ok(out.body.endsWith(sig));
  assert.ok(!out.body.includes('someone-else'));
  assert.doesNotMatch(out.body, /linkedin/, 'the signature carries one link only');
  assert.match(out.body, /github\.com\/kartik8567/);
});

test('number and technology extraction', () => {
  assert.deepEqual(numbersIn('5,000+ chunks, 1,832 records, 80%'), ['5000', '1832', '80']);
  assert.ok(techIn('Built with Node.js and PostgreSQL on AWS').includes('node.js'));
  assert.ok(techIn('We use Go and Kafka').includes('go'));
  assert.ok(!techIn('Let us go ahead').includes('go'));
});
