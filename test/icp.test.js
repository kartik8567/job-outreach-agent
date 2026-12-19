// ICP + credibility score, automatic website finding and the gate before research. Mock providers only.
import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { scoreIcp, precheckIcp, scamReason, screenCompany, icpGate, withModelVerdict } from '../src/pipeline/icp.js';
import { autoResolveWebsites, checkSite, resolveWebsite, siteNameMatches, looksLikeNewsOrDirectory, findWebsiteNow } from '../src/pipeline/website.js';
import { processCompany } from '../src/pipeline/run.js';
import { saveSettings } from '../src/lib/store.js';
import { sourceLabel, displayStatus } from '../src/lib/status.js';
import { pickSubjectStyle, subjectStyleOf, repeatIssues } from '../src/pipeline/rules.js';
import { refreshStoredChecker } from '../src/pipeline/checker.js';
import { loadProfile } from '../src/lib/profile.js';
import { createMockHttp } from '../src/providers/http/mock.js';
import { createMockLlm } from '../src/providers/llm/mock.js';
import { DEFAULT_ICP_RULES } from '../src/lib/icp-rules.js';
import { resetDb, useMocks, closeDb, query, stageOf } from './helpers.js';

beforeEach(async () => { await resetDb(); useMocks(); });
after(closeDb);

const page = (title, body, extra = '') => ({ body: `<html><head><title>${title}</title>${extra}</head><body>${body}</body></html>` });
const LEDGERBIRD = page('Ledgerbird | Reconciliation software for finance teams',
  '<h1>Ledgerbird</h1><p>Ledgerbird builds reconciliation software and APIs for finance teams in India. Our SaaS platform automates invoice matching for lending teams.</p>'
  + '<p>Founded in 2022, backed by Y Combinator and Accel. Team of 25 people in Bengaluru. Built with Node.js, PostgreSQL and React.</p>'
  + '<a href="/careers">Careers</a> <a href="https://github.com/ledgerbird">GitHub</a>',
  '<meta name="description" content="Ledgerbird is a SaaS platform that automates invoice reconciliation.">');
const site = async (http, url, name) => checkSite(http, url, name);
const rules = DEFAULT_ICP_RULES;

async function company(fields) {
  const f = { track: 'funded', stage: 'found', source: 'funding:YourStory', funding: null, ...fields };
  const { rows: [r] } = await query(
    `INSERT INTO companies(name, domain, website, source, stage, track, funding) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
    [f.name, f.domain || null, f.domain ? `https://${f.domain}` : null, f.source, f.stage, f.track, f.funding ? JSON.stringify(f.funding) : null]);
  return r.id;
}

test('a real software startup scores high, with all five parts and their reasons', async () => {
  const http = createMockHttp({ 'https://ledgerbird.example': LEDGERBIRD, 'https://ledgerbird.example/careers': page('Careers', "We're hiring a Backend Engineer (Node.js) and a Frontend Developer.") });
  const s = await site(http, 'https://ledgerbird.example', 'Ledgerbird');
  assert.equal(s.named, 'title');
  const r = scoreIcp({ name: 'Ledgerbird', domain: 'ledgerbird.example', source: 'funding:YourStory', site: s,
    pages: [{ url: 'https://ledgerbird.example/careers', kind: 'careers', text: "We're hiring a Backend Engineer (Node.js)." }],
    funding: { round: 'seed', title: 'Ledgerbird raises $3M seed led by Accel', date: '2026-12-01' }, now: '2026-12-18' }, { rules, threshold: 65 });
  assert.ok(r.pass, JSON.stringify(r.parts));
  assert.ok(r.total >= 85, `total ${r.total}`);
  assert.deepEqual(r.parts.map((p) => p.key), ['real', 'software', 'stage', 'hires', 'fit']);
  assert.deepEqual(r.parts.map((p) => p.max), [25, 20, 20, 20, 15]);
  assert.equal(r.parts[0].points, 25);
  assert.ok(r.parts.every((p) => p.reasons.length), 'every part explains itself');
  assert.match(r.parts.find((p) => p.key === 'fit').reasons.join(' '), /bengaluru/i);
});

test('auto-skip reasons: staffing, IT services, training, non-software, hardware lab, big company, rumour', () => {
  const S = (name, title, text, extra = {}) => scoreIcp({ name, domain: `${name.toLowerCase().replace(/\W/g, '')}.example`, site: { status: 200, reachable: true, named: 'title', title, text }, ...extra }, { rules, threshold: 65 });
  assert.equal(S('Talentbridge', 'Talentbridge | Recruitment agency', 'Talentbridge is a staffing agency and recruitment firm.').skip.category, 'staffing');
  assert.equal(S('Codecraft', 'Codecraft | Custom software development company', 'Hire dedicated developers for your project. Offshore development.').skip.category, 'it_services');
  assert.equal(S('NIIT', 'NIIT | Courses', 'Certification courses with placement assistance.').skip.category, 'training');
  assert.equal(S('Jewelbox', 'Jewelbox | Lab-grown diamond jewellery', 'Shop rings and earrings at our stores.', { funding: { title: 'D2C Jewellery Brand Jewelbox Raises $3.9 Mn To Scale Store Network' } }).skip.category, 'non_software');
  const kara = S('Kara', 'Kara | Advanced materials lab', 'We discover new battery materials in our wet lab.', { funding: { title: 'Y Combinator backed Kara raises $8.2M in seed funding' } });
  assert.equal(kara.skip.category, 'hardware');
  assert.match(kara.skip.reason, /hardware \/ materials/);
  assert.equal(S('GitLab', 'GitLab', 'The DevSecOps platform. Software.').skip.category, 'big_company');
  assert.equal(S('Acme Robotics Software', 'Acme', 'Acme builds software.', { funding: { title: 'Acme reportedly raises $5M' } }).skip.category, 'rumour');
  // A dessert brand whose site mentions one generic tech word is still not a software business (Creme Castle).
  assert.equal(S('Creme Castle', 'Creme Castle | Desserts', 'Order desserts and cakes online from our cloud kitchen. Dessert boxes, fashion-inspired cakes, dairy-free desserts.').skip?.category, 'non_software');
  // A software company that merely mentions a hardware word is not skipped.
  assert.equal(S('Ledgerly', 'Ledgerly | Invoice software platform', 'Ledgerly is a SaaS platform with APIs for billing teams at manufacturing companies.').skip, null);
});

test('scam job posts are skipped with the reason', () => {
  const cases = [
    [{ title: 'Data Entry Intern', description: 'Pay a registration fee of Rs 500 to confirm your seat.' }, /fee or deposit/],
    [{ title: 'Backend Developer', description: 'Contact us only on Telegram @hrdesk for the interview.' }, /Telegram/],
    [{ title: 'Software Intern', description: 'This is an unpaid internship for 6 months.' }, /unpaid/],
    [{ title: 'Remote Developer', description: 'Earn ₹25,000 per week from home!' }, /earn X a week/],
    [{ title: 'Developer', description: 'Send your CV to hiring.jobs2026@gmail.com today.' }, /personal mailbox/],
  ];
  for (const [post, re] of cases) assert.match(scamReason([post], 'Acme'), re, post.description);
  assert.match(scamReason([{ title: 'Developer', description: 'Good role.' }], 'Confidential'), /no company is named/);
  assert.equal(scamReason([{ title: 'Backend Engineer', description: 'Node.js, PostgreSQL. Apply on our careers page.' }], 'Acme'), null);
  const r = scoreIcp({ name: 'Quickjobs', domain: null, jobPosts: [cases[0][0]] }, { rules });
  assert.equal(r.skip.category, 'scam');
});

test('pre-check before any website: headline and name only', () => {
  assert.equal(precheckIcp({ name: 'Jewelbox', funding: { title: 'D2C Jewellery Brand Jewelbox Raises $3.9 Mn To Scale Store Network' } }).category, 'non_software');
  assert.equal(precheckIcp({ name: 'NIIT' }).category, 'training');
  assert.equal(precheckIcp({ name: 'DeepSeek', funding: { title: 'DeepSeek reportedly raises $15B' } }).category, 'big_company');
  assert.equal(precheckIcp({ name: 'Lawvek', funding: { title: 'Lawvek raises $550K pre-seed funding led by Neon Fund' } }), null);
});

test('website from the funding article: the startup\'s own link, never news, social or investor links', async () => {
  const article = 'https://yourstory.com/2026/12/kara-raises-seed';
  useMocks({ http: createMockHttp({
    [article]: page('Kara raises', '<a href="https://www.accel.com/">Accel</a> <a href="https://twitter.com/kara">Kara on X</a> <a href="https://inc42.com/x">Kara</a> led the round. <a href="https://www.karalabs.example/about">Kara</a> builds things.'),
    'https://karalabs.example': page('Kara Labs | Workflow software', '<p>Kara builds workflow software.</p>'),
  }) });
  const id = await company({ name: 'Kara', stage: 'domain_unverified', funding: { title: 'Kara raises $8.2M', url: article } });
  const { found } = await resolveWebsite({ id, name: 'Kara', funding: { url: article } });
  assert.equal(found.domain, 'karalabs.example');
  assert.match(found.how, /funding article \(yourstory\.com\)/);
});

test('website from the ATS job board page', async () => {
  useMocks({ http: createMockHttp({
    'https://jobs.lever.co/orbitron': page('Orbitron jobs', '<a class="main-header-logo" href="https://orbitron.example/"><img alt="Orbitron"></a>'),
    'https://orbitron.example': page('Orbitron | Fleet APIs', '<p>Orbitron builds fleet tracking APIs.</p>'),
  }) });
  const id = await company({ name: 'Orbitron', stage: 'domain_unverified', track: 'job', source: 'web_search' });
  await query(`INSERT INTO job_posts(company_id, url, title, location, source) VALUES ($1,'https://jobs.lever.co/orbitron/123','Backend Engineer','Noida','web_search')`, [id]);
  const { found } = await resolveWebsite({ id, name: 'Orbitron' });
  assert.equal(found.domain, 'orbitron.example');
  assert.match(found.how, /job board \(jobs\.lever\.co\)/);
});

test('likely domains: a parked / for-sale page is rejected, a page that names the company is accepted (.tech too)', async () => {
  useMocks({ http: createMockHttp({
    'https://lawvek.com': page('lawvek.com is for sale', 'Buy this domain. Make an offer on this domain today.'),
    'https://lawvek.ai': page('Coming soon', 'Something new.'),
    'https://lawvek.tech': page('Lawvek | Contract software for in-house legal teams', '<p>Lawvek builds contract review software. Lawvek is used by legal teams.</p>'),
  }) });
  const http = createMockHttp({ 'https://lawvek.com': page('lawvek.com is for sale', 'Buy this domain.') });
  const parked = await checkSite(http, 'https://lawvek.com', 'Lawvek');
  assert.ok(parked.parked);
  const funding = { title: 'Lawvek raises $550K pre-seed to build contract review tools for legal teams' };
  const id = await company({ name: 'Lawvek', stage: 'domain_unverified', funding });
  const { found, tried } = await resolveWebsite({ id, name: 'Lawvek', funding });
  assert.equal(found.domain, 'lawvek.tech');
  assert.ok(tried.some((t) => /likely domains/.test(t)));
  // A namesake abroad with nothing linking it to the headline is not taken.
  useMocks({ http: createMockHttp({ 'https://vedanova.com': page('VedaNova | Freelance CTO in Vorarlberg', '<p>VedaNova: cloud architecture consulting in Austria. VedaNova.</p>') }) });
  const v = await company({ name: 'VedaNova', stage: 'domain_unverified', funding: { title: 'VedaNova Raises $200,000 in Pre-Seed Funding' } });
  assert.equal((await resolveWebsite({ id: v, name: 'VedaNova', funding: { title: 'VedaNova Raises $200,000 in Pre-Seed Funding' } })).found, null);
  assert.equal(siteNameMatches('The Healthy Binge', { title: 'Healthy Binge | Snacks' }), 'title');
  assert.equal(siteNameMatches('Kara', { title: 'Welcome', text: 'Karaoke nights every Friday.' }), null);
});

test('the one website search runs only when Settings allows it, at most once per company, and is recorded', async () => {
  const calls = [];
  const llm = { async run(task, opts) {
    calls.push({ task, opts });
    return { text: 'https://vedanova.example', json: null, sources: [{ url: 'https://vedanova.example', title: 'VedaNova' }], usage: { input_tokens: 3000, output_tokens: 40, web_searches: 1 }, model: opts.model };
  } };
  useMocks({ llm, http: createMockHttp({ 'https://vedanova.example': page('VedaNova | AI tutor app', '<p>VedaNova builds an AI tutor app.</p>') }) });
  const id = await company({ name: 'VedaNova', stage: 'domain_unverified', source: 'funding:Google News', funding: { title: 'VedaNova Raises $200,000 in Pre-Seed Funding' } });
  await saveSettings({ researchMode: 'free' });
  let r = await autoResolveWebsites();
  assert.equal(calls.length, 0, 'free mode: no search by default');
  assert.equal(r.needsOwner.length, 1);
  assert.ok(r.needsOwner[0].tried.some((t) => /web search off/.test(t)));
  assert.equal(await stageOf(id), 'domain_unverified', 'a funded startup waits for Kartik');

  await saveSettings({ allowWebsiteSearch: true });
  r = await autoResolveWebsites();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].task, 'find_website');
  assert.equal(calls[0].opts.tools[0].max_uses, 1);
  assert.equal(r.cleared[0].domain, 'vedanova.example');
  assert.equal(await stageOf(id), 'found');
  const { rows: [u] } = await query(`SELECT web_searches FROM api_usage WHERE stage='website' AND company_id=$1`, [id]);
  assert.equal(u.web_searches, 1);

  // Never a second search for the same company.
  await query(`UPDATE companies SET stage='domain_unverified', domain=NULL, website=NULL WHERE id=$1`, [id]);
  await autoResolveWebsites();
  assert.equal(calls.length, 1);
});

test('job-board listings that stay anonymous are skipped; pre-check failures are skipped before any fetch; known names merge', async () => {
  const job = await company({ name: 'Astranova Mobility', stage: 'domain_unverified', track: 'job', source: 'web_search' });
  const niit = await company({ name: 'NIIT', stage: 'domain_unverified', track: 'job', source: 'web_search' });
  const known = await company({ name: 'Astrobase', domain: 'astrobase.example', stage: 'found' });
  const dup = await company({ name: 'Astrobase Space Technologies', stage: 'domain_unverified', source: 'funding:Google News' });
  const r = await autoResolveWebsites();
  assert.equal(await stageOf(job), 'skipped');
  assert.match(r.skipped.find((x) => x.id === job).reason, /Anonymous job-board listing/);
  assert.equal(await stageOf(niit), 'skipped');
  assert.match(r.skipped.find((x) => x.id === niit).reason, /training/);
  assert.equal(r.merged[0].domain, 'astrobase.example');
  assert.equal((await query('SELECT count(*)::int n FROM companies WHERE id=$1', [dup])).rows[0].n, 0);
  assert.equal(await stageOf(known), 'found');
  const { rows: [ev] } = await query(`SELECT detail FROM events WHERE company_id=$1 AND kind='stage' ORDER BY id DESC LIMIT 1`, [job]);
  assert.equal(ev.detail.by, 'icp');
});

test('the gate: a failing company is skipped before research; un-skipping overrides it', async () => {
  await saveSettings({ icpThreshold: 65 });
  const llm = createMockLlm();
  useMocks({ llm, http: createMockHttp({ 'https://stepwell.example': page('Stepwell | Handmade leather footwear', '<p>Stepwell makes handmade leather footwear in Agra.</p>') }) });
  const id = await company({ name: 'Stepwell', domain: 'stepwell.example' });
  assert.equal(await processCompany(id), 'skipped');
  assert.equal(await stageOf(id), 'skipped');
  const { rows: [c] } = await query('SELECT icp, icp_score FROM companies WHERE id=$1', [id]);
  assert.equal(c.icp.skip.category, 'non_software');
  assert.equal(c.icp.skipped_by_icp, true);
  assert.ok(!llm.calls?.some?.((x) => x.task === 'research_notes'));
  const st = displayStatus({ stage: 'skipped', skipped_by_icp: true, icp_skip_reason: c.icp.skip_reason });
  assert.equal(st.label, 'Not a fit');
  assert.match(st.detail, /^not a software business/);

  await query(`UPDATE companies SET icp_override=true, stage='found' WHERE id=$1`, [id]);
  assert.equal(await icpGate(id), true);
});

test('a low score without a hard skip also stops research, with the weakest parts named', async () => {
  await saveSettings({ icpThreshold: 65 });
  useMocks({ http: createMockHttp({ 'https://quietco.example': page('Quietco', '<p>Quietco. Contact us.</p>') }) });
  const id = await company({ name: 'Quietco', domain: 'quietco.example' });
  const r = await screenCompany(id);
  assert.equal(r.pass, false);
  assert.equal(r.action, 'skipped');
  assert.match(r.skip_reason || (await query('SELECT icp FROM companies WHERE id=$1', [id])).rows[0].icp.skip_reason, /ICP score \d+ is below 65 \(weakest:/);
});

test('companies at email stage are only scored and flagged, never moved', async () => {
  await saveSettings({ icpThreshold: 65 });
  useMocks({ http: createMockHttp({ 'https://gitlab.example': page('GitLab', 'The DevSecOps platform.') }) });
  const id = await company({ name: 'GitLab', domain: 'gitlab.example', stage: 'email_ready', track: 'job', source: 'ats:greenhouse' });
  const r = await screenCompany(id);
  assert.equal(r.action, 'flagged');
  assert.equal(await stageOf(id), 'email_ready');
});

test('an ambiguous site gets one small Haiku check, recorded as icp usage', async () => {
  const llm = createMockLlm();
  useMocks({ llm, http: createMockHttp({ 'https://dronix.example': page('Dronix | Drone fleet software', '<p>Dronix builds drones for farms and the software that flies them. Our team plans every route for farmers across India, season after season, with care and attention.</p>') }) });
  const id = await company({ name: 'Dronix', domain: 'dronix.example' });
  const r = await screenCompany(id, { apply: false });
  assert.equal(r.model.kind, 'software_product');
  assert.equal(r.skip, null);
  const { rows } = await query(`SELECT model FROM api_usage WHERE stage='icp' AND company_id=$1`, [id]);
  assert.equal(rows.length, 1);
  // Without the model the doubt costs points instead.
  const r2 = await screenCompany(id, { apply: false, useModel: false });
  assert.ok(r2.total < r.total);
  const v = withModelVerdict({ total: 50, threshold: 65, pass: false, parts: [{ key: 'software', points: 5, max: 20, reasons: [] }], skip: null }, { kind: 'hardware', reason: 'Sells drones' });
  assert.equal(v.skip.category, 'hardware');
});

test('the website prompt shows where the company really came from', () => {
  assert.equal(sourceLabel('funding:YourStory'), 'Found via funding news: YourStory');
  assert.equal(sourceLabel('funding:Google News', 'Inc42'), 'Found via funding news: Inc42 (Google News)');
  assert.equal(sourceLabel('web_search'), 'Found via a job board in web search results');
  assert.match(displayStatus({ stage: 'domain_unverified', source: 'funding:YourStory' }).detail, /^Found via funding news: YourStory\./);
  assert.doesNotMatch(displayStatus({ stage: 'domain_unverified', source: 'funding:YourStory' }).detail, /job board/);
});

test('ICP settings validate and round-trip', async () => {
  await assert.rejects(saveSettings({ icpThreshold: 120 }), /from 0 to 100/);
  await assert.rejects(saveSettings({ icpRules: { nope: 'x' } }), /Unknown ICP rule list/);
  const s = await saveSettings({ icpThreshold: 70, icpRules: { places: 'Pune, Noida' }, researchMode: 'lean' });
  assert.equal(s.icpThreshold, 70);
  assert.deepEqual(s.icpRules.places, ['pune', 'noida']);
  assert.deepEqual(s.icpRules.software, DEFAULT_ICP_RULES.software);
  assert.equal(s.websiteSearchOn, true, 'on by default in lean');
  const back = await saveSettings({ icpRules: null, researchMode: 'free' });
  assert.deepEqual(back.icpRules.places, DEFAULT_ICP_RULES.places);
  assert.equal(back.websiteSearchOn, false, 'off by default in free');
});

test('subject styles rotate harder: never one of the last two styles, short lowercase lines stay occasional', () => {
  const subjects = [];
  for (let i = 0; i < 10; i++) {
    const style = pickSubjectStyle(subjects);
    subjects.unshift({ question: 'How does it scale?', statement: 'Fixing bad records before they land', short: 'loved the demo', pairing: 'AutoMatch + a dedupe pipeline' }[style]);
  }
  const styles = subjects.map(subjectStyleOf).reverse();
  for (let i = 2; i < styles.length; i++) assert.ok(styles[i] !== styles[i - 1] && styles[i] !== styles[i - 2], styles.join(' '));
  for (let i = 0; i + 5 <= styles.length; i++) assert.ok(styles.slice(i, i + 5).filter((x) => x === 'short').length <= 2, styles.join(' '));
  const recent = [{ subject: 'loved the sandbox demo' }, { subject: 'How do you keep installs in sync?' }, { subject: 'really liked autopilot' }];
  assert.ok(repeatIssues({ subject: 'nice work on ledgers', text: 'Hi,\n\nSomething new here.' }, recent).some((i) => /short lowercase/.test(i.detail)));
});

test('a stored fact check is re-verified in code: the old "360" employer flag clears, a real gap stays', () => {
  const checker = { passed: false, issues: [
    { rule: 'unsupported_candidate_claim', detail: '"At 360 Digital Transformation I moved Sales Desk onto a production backend.": 360 is not in the resume entry quoted as evidence' },
    { rule: 'unsupported_company_claim', detail: '"Starloom\'s backend uses workers and CI.": The brief does not mention workers.' }],
  claims: [
    { about: 'candidate', kind: 'fact', claim: 'At 360 Digital Transformation I moved Sales Desk onto a production backend.', supported: true, evidence: 'Moved the Sales Desk app to a production backend', verified: false, why: '360 is not in the resume entry quoted as evidence' },
    { about: 'company', kind: 'fact', claim: "Starloom's backend uses workers and CI.", supported: false, source_url: null, note: 'The brief does not mention workers.', verified: false, why: 'The brief does not mention workers.' }] };
  const out = refreshStoredChecker(checker, { profile: loadProfile(), sources: new Set() });
  assert.ok(out.claims[0].verified);
  assert.equal(out.issues.length, 1);
  assert.match(out.issues[0].detail, /workers/);
});

test('a found company whose stored domain is parked goes back to "needs website" instead of being skipped', async () => {
  await saveSettings({ icpThreshold: 65 });
  useMocks({ http: createMockHttp({ 'https://soketai.example': page('soketai.example for sale | Spaceship.com', 'Buy this domain. Make an offer on this domain.') }) });
  const id = await company({ name: 'Soket AI', domain: 'soketai.example', funding: { title: 'Soket AI raises $27 mn seed funding' } });
  const r = await screenCompany(id);
  assert.equal(r.action, 'website_reset');
  const { rows: [c] } = await query('SELECT stage, domain, icp FROM companies WHERE id=$1', [id]);
  assert.equal(c.stage, 'domain_unverified');
  assert.equal(c.domain, null);
  assert.equal(c.icp.website.rejected, 'soketai.example');
});

test('the website search never takes a news, data or directory site for the company', async () => {
  const newsHome = page('CIOL - Latest news on tech, startups and enterprise IT',
    '<p>Latest news. Top stories. Subscribe to our newsletter.</p><p>Hylan Power One raises seed funding for green hydrogen.</p><p>Hylan Power One bags $2M.</p><p>Another startup raises Series A.</p>');
  const dirPage = page('Hylan Power One - Company Profile', '<p>Company profile. Employees: 11-50. Headquarters: Pune. Competitors. Total funding.</p><p>Hylan Power One</p>');
  const realSite = page('Hylan | Green hydrogen systems', '<p>Hylan builds electrolysers for green hydrogen in India.</p>');
  assert.equal(looksLikeNewsOrDirectory({ title: 'CIOL - Latest news', text: 'Latest news. Top stories. Subscribe to our newsletter.' }), 'news site');
  assert.equal(looksLikeNewsOrDirectory({ title: 'Acme | Payments API', text: 'Acme raises Series A (press). Read our docs.' }), null);

  const answers = { 'Hylan Power One': 'https://www.ciol.com/', 'Tracxn Test': 'https://profiles.example-directory.com/hylan' };
  let llmText = answers['Hylan Power One'];
  let sources = [{ url: 'https://www.ciol.com/hylan-power-one-raises', title: 'Hylan raises' }, { url: 'https://dealroom.co/companies/hylan', title: 'Hylan' }];
  const llm = { async run(task) { return { text: llmText, json: null, sources, usage: { input_tokens: 3000, output_tokens: 40, web_searches: 1 } }; } };
  useMocks({ llm, http: createMockHttp({ 'https://ciol.com': newsHome }) });
  await saveSettings({ allowWebsiteSearch: true });
  const id = await company({ name: 'Hylan Power One', stage: 'domain_unverified', source: 'funding:Google News', funding: { title: 'Hylan Power One raises seed funding' } });
  let r = await findWebsiteNow(id);
  assert.equal(r.found, null, 'a news homepage that mentions the company is not its website');
  assert.ok(r.tried.some((t) => /rejected ciol\.com|ignored news\/data sites: .*ciol\.com/.test(t)), r.tried.join(' | '));
  assert.equal(await stageOf(id), 'domain_unverified');

  // A directory page whose domain does not fit the name is turned down too; the real site is taken.
  llmText = 'https://example-directory.com/hylan https://gohylan.com';
  sources = [{ url: 'https://gohylan.com/', title: 'Hylan' }];
  useMocks({ llm, http: createMockHttp({ 'https://example-directory.com': dirPage, 'https://gohylan.com': realSite }) });
  const id2 = await company({ name: 'Hylan', stage: 'domain_unverified', source: 'funding:Google News', funding: { title: 'Hylan raises seed funding' } });
  r = await findWebsiteNow(id2);
  assert.equal(r.found, 'gohylan.com');
});

test('a score made from one website is not reused after the domain changes', async () => {
  await saveSettings({ icpThreshold: 65 });
  useMocks({ llm: createMockLlm(), http: createMockHttp({
    'https://vedanova.example': page('VedaNova | Cloud and AI architecture', '<p>VedaNova builds cloud software and LLM agents. SaaS platform. VedaNova.</p>'),
    'https://vedanovacare.example': page('VedaNova Care | Joint pain clinics', '<p>VedaNova Care runs joint pain clinics and physiotherapy centres. Book a clinic visit. VedaNova.</p>'),
  }) });
  const id = await company({ name: 'VedaNova', domain: 'vedanova.example', funding: { title: 'VedaNova raises pre-seed funding' } });
  await icpGate(id);
  const { rows: [first] } = await query('SELECT icp FROM companies WHERE id=$1', [id]);
  assert.equal(first.icp.domain, 'vedanova.example');
  await query(`UPDATE companies SET domain='vedanovacare.example', website='https://vedanovacare.example' WHERE id=$1`, [id]);
  await icpGate(id);
  const { rows: [second] } = await query('SELECT icp FROM companies WHERE id=$1', [id]);
  assert.equal(second.icp.domain, 'vedanovacare.example', 'scored again for the new website');
  assert.equal(second.icp.site.title, 'VedaNova Care | Joint pain clinics');
});
