// Tailored resume: truthful (only reorders/selects base content), deterministic, <= 2 pages, attached.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parseResume, renderResume, resumeText, splitTopLevel, loadBaseHtml } from '../src/resume/base.js';
import { tailorResume, validateTailored, roleFor, summaryFor, keysFor } from '../src/resume/tailor.js';
import { htmlToPdf, pdfPageCount, findChromium } from '../src/resume/pdf.js';
import { buildTailoredResume, attachmentFor, setUseTailored, resumeFileName, getResumeRow, applyStored, loadBase } from '../src/resume/service.js';
import { discover } from '../src/pipeline/discover.js';
import { processCompany } from '../src/pipeline/run.js';
import { saveSettings } from '../src/lib/store.js';
import { resetDb, useMocks, closeDb, query, companyId } from './helpers.js';

const html = fs.readFileSync(new URL('../fixtures/resume-base.html', import.meta.url), 'utf8');
const base = parseResume(html);
const clone = (x) => structuredClone(x);
const BACKEND_JOB = {
  jobTitle: 'Backend Engineer (Node.js)',
  jobText: 'We build APIs in Node.js and Express on PostgreSQL with Redis queues, Docker and AWS (ECS, S3). You will design REST APIs and microservices. 0-2 years.',
  stack: ['Node.js', 'PostgreSQL', 'Redis', 'Docker', 'AWS'],
};
const ML_JOB = { jobTitle: 'Software Engineer, Computer Vision', jobText: 'Python, OpenCV and TensorFlow for camera feeds; scikit-learn models.', stack: ['Python', 'OpenCV'] };

test('the committed base fixture has no real address, phone or email', () => {
  assert.doesNotMatch(html, /pocket-\d|flat no|sector-\d|\b\d{6}\b/i);
});

test('parse then render reproduces the base resume text exactly', () => {
  assert.equal(resumeText(renderResume(base)), resumeText(html));
  assert.equal(base.skills.length, 8);
  assert.equal(base.experience.length, 3);
  assert.equal(base.projects.length, 5);
  assert.deepEqual(splitTopLevel('AWS (EC2, S3), Docker, Kubernetes (basics)'), ['AWS (EC2, S3)', 'Docker', 'Kubernetes (basics)']);
  assert.ok(keysFor('AWS (EC2, S3, ECS, RDS, Lambda)').includes('ec2'));
});

test('a backend Node.js job puts the matching stack first, picks backend projects and keeps everything truthful', () => {
  const { resume, changes, role } = tailorResume(base, BACKEND_JOB);
  assert.equal(role, 'Node.js developer');
  assert.match(resume.summary, /^Node\.js developer who has built/);
  assert.equal(resume.skills[0].label, 'Backend');
  assert.equal(resume.skills[0].items[0].text, 'Node.js');
  const db = resume.skills.find((g) => g.label === 'Databases');
  assert.equal(db.items[0].text, 'PostgreSQL');
  assert.equal(resume.projects.length, 4);
  assert.ok(!resume.projects.some((p) => /SignalMind/.test(p.name)), 'computer vision project left out for a backend job');
  assert.ok(changes.length >= 3);
  assert.equal(validateTailored(base, resume).ok, true, validateTailored(base, resume).errors.join('; '));
});

test('a computer vision job keeps the OpenCV projects', () => {
  const { resume } = tailorResume(base, ML_JOB);
  assert.ok(resume.projects.slice(0, 2).some((p) => /BlazeEye|SignalMind/.test(p.name)));
  assert.equal(validateTailored(base, resume).ok, true);
});

test('tailoring is deterministic', () => {
  assert.deepEqual(tailorResume(base, BACKEND_JOB), tailorResume(base, BACKEND_JOB));
});

test('role templates come from a fixed set and only replace the opening role', () => {
  assert.equal(roleFor('Full Stack Developer - Freshers'), 'Full-stack developer');
  assert.equal(roleFor('Python Developer (Fresher)'), 'Python developer');
  assert.equal(roleFor('SDE 1'), 'Software engineer');
  assert.equal(roleFor('Account Executive'), null);
  assert.equal(summaryFor(base.summary, null), base.summary);
  assert.equal(summaryFor(base.summary, 'Backend developer').replace(/^Backend developer/, ''), base.summary.replace(/^Full-stack developer/, ''));
});

test('the validator rejects anything that is not in the base resume', () => {
  const good = tailorResume(base, BACKEND_JOB).resume;
  const cases = {
    'added skill': (r) => { r.skills[0].items.push({ id: 'sk1.99', text: 'Go' }); },
    'renamed skill': (r) => { r.skills[0].items[0] = { ...r.skills[0].items[0], text: 'Node.js (expert)' }; },
    'skill moved to another group': (r) => { r.skills[1].items.push(r.skills[0].items.pop()); },
    'changed number': (r) => { const b = r.experience[0].bullets.find((x) => /1,832/.test(x.text)); b.text = b.text.replace('1,832', '18,320'); },
    'new bullet': (r) => { r.experience[0].bullets.push({ id: 'ex0.99', text: 'Led a team of 10 engineers.' }); },
    'bullet moved between jobs': (r) => { r.experience[1].bullets.push(r.experience[0].bullets[0]); },
    'invented project': (r) => { r.projects.push({ id: 'pr9', name: 'Kafka Pipeline', stack: 'Kafka, Go', bullets: [{ id: 'pr9.0', text: 'Streamed 1M events a day.' }] }); },
    'edited project stack': (r) => { r.projects[0] = { ...r.projects[0], stack: `${r.projects[0].stack}, Kubernetes` }; },
    'edited summary': (r) => { r.summary = `${r.summary} I have 3 years of experience.`; },
    'unlisted role title': (r) => { r.summary = r.summary.replace(/^[^w]+who/, 'Senior staff engineer who'); },
    'changed employer dates': (r) => { r.experience[0] = { ...r.experience[0], dates: 'Jan 2025 - Dec 2026' }; },
    'dropped a job': (r) => { r.experience.pop(); },
    'duplicated skill': (r) => { r.skills[0].items.push(r.skills[0].items[0]); },
    'changed contact': (r) => { r.contactHtml = `${r.contactHtml} | portfolio.example`; },
    'changed education': (r) => { r.tail[0] = { ...r.tail[0], html: r.tail[0].html.replace('7.50', '9.50') }; },
  };
  for (const [name, mutate] of Object.entries(cases)) {
    const r = clone(good);
    mutate(r);
    const v = validateTailored(base, r);
    assert.equal(v.ok, false, `validator accepted: ${name}`);
  }
});

test('random job posts always produce a valid tailored resume', () => {
  const words = ['Node.js', 'Python', 'React', 'PostgreSQL', 'Redis', 'Docker', 'Kubernetes', 'AWS', 'Go', 'Rust', 'Kafka', 'GraphQL',
    'OpenCV', 'TensorFlow', 'LLM', 'RAG', 'microservices', 'REST', 'CI/CD', 'MongoDB', 'Java', 'Spring', 'TypeScript', 'Next.js', 'DSA'];
  let seed = 7;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2 ** 31; return seed / 2 ** 31; };
  for (let i = 0; i < 200; i++) {
    const pick = () => words[Math.floor(rnd() * words.length)];
    const jobText = Array.from({ length: 1 + Math.floor(rnd() * 12) }, pick).join(', ');
    const titles = ['Backend Developer', 'Full Stack Engineer', 'SDE 1', 'Python Developer', 'Data Analyst', 'Node.js Developer', ''];
    const { resume } = tailorResume(base, { jobTitle: titles[i % titles.length], jobText, stack: [pick(), pick()] });
    const v = validateTailored(base, resume);
    assert.equal(v.ok, true, `${jobText}: ${v.errors.join('; ')}`);
    assert.ok(resume.projects.length >= 3 && resume.projects.length <= 4);
  }
});

const chrome = findChromium();
test('the tailored resume renders to a PDF of at most 2 pages', { skip: !chrome && 'no Chromium on this machine' }, async () => {
  const baseOut = await htmlToPdf(html);
  assert.ok(baseOut.pages >= 1 && baseOut.pages <= 2, `base is ${baseOut.pages} pages`);
  for (const job of [BACKEND_JOB, ML_JOB]) {
    const { pdf, pages } = await htmlToPdf(renderResume(tailorResume(base, job).resume));
    assert.ok(pages >= 1 && pages <= 2, `tailored is ${pages} pages`);
    assert.equal(pdfPageCount(pdf), pages);
    assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
  }
});

test('file names are safe and per company', () => {
  assert.equal(resumeFileName('Quickhyre AI'), 'Kartik_Resume_Quickhyre_AI.pdf');
  assert.equal(resumeFileName('A&B / Labs!'), 'Kartik_Resume_A_B_Labs.pdf');
});

// ---------------------------------------------------------------- stored per company
let id;
before(async () => {
  await resetDb();
  useMocks();
  await discover();
  id = await companyId('tiffinbox.example');
  await processCompany(id);
});
after(closeDb);

test('the pipeline stores a validated tailored resume when the email is written', { skip: !chrome && 'no Chromium' }, async () => {
  const row = await getResumeRow(id, { withPdf: true });
  assert.ok(row, 'resume row exists');
  assert.equal(row.validation.ok, true);
  assert.equal(row.file_name, 'Kartik_Resume_Tiffinbox_Labs.pdf');
  assert.ok(row.pages <= 2);
  assert.ok(row.pdf.length > 1000);
  const rebuilt = applyStored(loadBase().base, row.tailored);
  assert.equal(validateTailored(loadBase().base, rebuilt).ok, true);
  assert.ok(!/pocket-\d|flat no/i.test(loadBaseHtml()));
});

test('Kartik can switch a company back to the base resume, and the setting turns tailoring off everywhere', { skip: !chrome && 'no Chromium' }, async () => {
  assert.equal((await attachmentFor(id)).filename, 'Kartik_Resume_Tiffinbox_Labs.pdf');
  await setUseTailored(id, false);
  assert.equal((await attachmentFor(id)).tailored, false);
  await setUseTailored(id, true);
  assert.equal((await attachmentFor(id)).tailored, true);
  await saveSettings({ tailorResume: false });
  assert.equal((await attachmentFor(id)).filename, 'test-resume.pdf');
  await saveSettings({ tailorResume: true });
});

test('a rendering failure falls back to the base resume instead of blocking the email', async () => {
  const prev = process.env.CHROMIUM_PATH;
  const other = (await query("SELECT id FROM companies WHERE domain='ledgerly.example'")).rows[0].id;
  await query('DELETE FROM resumes WHERE company_id=$1', [other]);
  process.env.CHROMIUM_PATH = process.execPath; // not a browser: rendering fails
  try {
    const row = await buildTailoredResume(other);
    assert.ok(row.validation.ok);
    assert.ok(row.error, 'the rendering error is stored for the review screen');
    const att = await attachmentFor(other);
    assert.equal(att.tailored, false);
    assert.equal(att.filename, 'test-resume.pdf');
  } finally {
    if (prev === undefined) delete process.env.CHROMIUM_PATH; else process.env.CHROMIUM_PATH = prev;
  }
});
