// Free sources (job-board APIs, remote-job APIs, funding RSS, job-alert emails), freshness, ranking and the
// two outreach tracks. Saved fixtures only: no network.
import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { discover, fromAlerts } from '../src/pipeline/discover.js';
import { processCompany, selectCompanies } from '../src/pipeline/run.js';
import { parseBoard } from '../src/sources/ats.js';
import { parseRemotive, parseRemoteOk, openToIndia } from '../src/sources/remote.js';
import { fundingItems, parseFundingHeadline, parseRss } from '../src/sources/funding.js';
import { parseAlertHtml, platformOf, gmailQuery, ALERT_PLATFORMS } from '../src/sources/alerts.js';
import { isFresh, matchJob } from '../src/pipeline/match.js';
import { scoreCompany, stackFit } from '../src/pipeline/score.js';
import { checkRules } from '../src/pipeline/rules.js';
import { saveSettings, getSettings } from '../src/lib/store.js';
import { createMockLlm } from '../src/providers/llm/mock.js';
import { createMockGmail } from '../src/providers/gmail/mock.js';
import { resetDb, useMocks, closeDb, query, companyId } from './helpers.js';

beforeEach(async () => { await resetDb(); useMocks(); });
after(closeDb);

const NOW = new Date('2026-12-17T12:00:00Z');
const fixture = (p) => fs.readFileSync(new URL(`../fixtures/${p}`, import.meta.url), 'utf8');

test('job-board parsers: SmartRecruiters, Workable and Recruitee', () => {
  const sr = parseBoard('smartrecruiters', { content: [{ id: '744000166926384', name: 'Backend Engineer', company: { identifier: 'ixigo' }, releasedDate: '2026-12-14T11:29:38Z',
    location: { city: 'Gurgaon', country: 'in', remote: false }, typeOfEmployment: { label: 'Full-time' }, function: { label: 'Engineering' } }] });
  assert.deepEqual([sr[0].title, sr[0].location, sr[0].url, sr[0].postedAt], ['Backend Engineer', 'Gurgaon, India', 'https://jobs.smartrecruiters.com/ixigo/744000166926384', '2026-12-14T11:29:38Z']);
  const wk = parseBoard('workable', { jobs: [{ title: 'Node.js Developer', city: 'Noida', country: 'India', url: 'https://apply.workable.com/x/j/ABC/', published_on: '2026-12-10', telecommuting: false }] });
  assert.equal(wk[0].location, 'Noida, India');
  const rc = parseBoard('recruitee', { offers: [{ title: 'Python Developer', city: 'Delhi', country: 'India', careers_url: 'https://x.recruitee.com/o/python', published_at: '2026-12-12 10:00:00 UTC', status: 'published', remote: true }] });
  assert.equal(rc[0].location, 'Delhi, India, Remote');
  assert.ok(matchJob(sr[0], { locations: ['Gurugram', 'Noida', 'Delhi', 'Bengaluru', 'Remote (India)'] }).ok);
});

test('remote-job APIs keep only posts open to India', () => {
  assert.equal(openToIndia('Worldwide'), true);
  assert.equal(openToIndia('India'), true);
  assert.equal(openToIndia('USA only'), false);
  assert.equal(openToIndia('APAC'), true);
  const r = parseRemotive({ jobs: [
    { title: 'Junior Backend Engineer', company_name: 'Orbitly', url: 'https://remotive.com/1', publication_date: '2026-12-15T09:00:00', candidate_required_location: 'Worldwide', job_type: 'full_time' },
    { title: 'Backend Engineer', company_name: 'X', url: 'https://remotive.com/2', publication_date: '2026-12-15T09:00:00', candidate_required_location: 'USA only' },
  ] });
  assert.deepEqual(r.map((j) => j.company), ['Orbitly']);
  assert.equal(r[0].postedAt, '2026-12-15T09:00:00Z');
  const ok = parseRemoteOk([{ legal: 'terms' }, { id: '1', position: 'Backend Dev', company: 'Y', location: 'Worldwide', date: '2026-12-16T10:00:00+00:00', url: 'https://remoteok.com/1' }, { id: '2', position: 'Dev', company: 'Z', location: 'USA' }]);
  assert.deepEqual(ok.map((j) => j.company), ['Y']);
});

test('freshness: posts older than 30 days are dropped, undated posts kept', () => {
  assert.equal(isFresh('2026-12-10T00:00:00Z', { now: NOW }), true);
  assert.equal(isFresh('2026-11-16T00:00:00Z', { now: NOW }), false, '31 days old');
  assert.equal(isFresh(null, { now: NOW }), true);
});

test('funding feeds: headlines parsed in code, funds and market reports skipped, 60-day window', () => {
  const items = fundingItems(fixture('feeds/google-news-funding.xml'), { feed: 'Google News', now: NOW });
  const names = items.map((i) => i.company);
  for (const n of ['Plutas.ai', 'Aktoria Robotics', 'Unmannd', 'InCore Semiconductors', 'VyomIC']) assert.ok(names.includes(n), `missing ${n}`);
  assert.ok(!names.some((n) => /Epiq|Indian Startup|Scapia/.test(n)), 'fund close, market report and the 136-day-old round are dropped');
  const plutas = items.find((i) => i.company === 'Plutas.ai');
  assert.deepEqual([plutas.amount, plutas.round, plutas.investors, plutas.date], ['Rs 12.5 Crore', 'seed', 'Next Bharat Ventures', '2026-12-17']);
  assert.equal(plutas.title, 'Plutas.ai Raises Rs 12.5 Crore Seed Funding Led by Next Bharat Ventures', 'publisher suffix removed');
  assert.equal(items.find((i) => i.company === 'InCore Semiconductors').round, 'Series A');
  assert.equal(parseFundingHeadline('Cargo Drone Maker Unmannd Raises ₹47.65 Crore in Accel-Led Seed Round').company, 'Unmannd');
  assert.equal(parseFundingHeadline('Former Flipkart Exec Anil Goteti’s Scapia Raises $9 Mn In Seed Funding').company, 'Scapia');
  assert.equal(parseRss('<rss><channel></channel></rss>').length, 0);
});

test('ranking: stack fit, recency, place, early funding stage; contract-only pushed down', () => {
  const post = (o) => ({ title: 'Backend Developer', location: 'Gurugram', description: 'Node.js, TypeScript, PostgreSQL, Docker, AWS', posted_at: '2026-12-15T00:00:00Z', match_reason: 'open to freshers / early career', ...o });
  const ncr = scoreCompany({ company: { track: 'job' }, posts: [post()], now: NOW });
  const blr = scoreCompany({ company: { track: 'job' }, posts: [post({ location: 'Bengaluru' })], now: NOW });
  const old = scoreCompany({ company: { track: 'job' }, posts: [post({ posted_at: '2026-11-25T00:00:00Z' })], now: NOW });
  const contract = scoreCompany({ company: { track: 'job' }, posts: [post({ title: 'Web Developer', match_reason: 'type: Contract' })], now: NOW });
  const withContact = scoreCompany({ company: { track: 'job' }, posts: [post()], hasContact: true, now: NOW });
  assert.ok(ncr.total > blr.total, 'Delhi NCR above Bengaluru');
  assert.ok(ncr.total > old.total, 'newer post first');
  assert.ok(contract.parts.some((p) => p.key === 'job_type' && p.points < 0));
  assert.ok(withContact.total > ncr.total, 'a public contact ranks higher');
  const fit = stackFit('Node.js and Python with FastAPI');
  for (const s of ['Node.js', 'Python', 'FastAPI']) assert.ok(fit.includes(s), s);
  assert.ok(!fit.includes('React'));
  const seed = scoreCompany({ company: { track: 'funded', funding: { round: 'seed', date: '2026-12-12' } }, now: NOW });
  const late = scoreCompany({ company: { track: 'funded', funding: { round: 'Series D', date: '2026-12-12' } }, now: NOW });
  assert.ok(seed.total > late.total);
  assert.ok(seed.parts.every((p) => p.why));
});

test('funded-track emails must not claim a job posting exists; job-track emails may name the role', () => {
  const body = 'Hi team,\n\nCould you consider me for the opening? I saw your posting for a backend role.\n\nThanks,';
  assert.ok(checkRules({ subject: 'Backend developer – Kartik', body, track: 'funded' }).issues.some((i) => i.rule === 'no_job_post'));
  assert.ok(!checkRules({ subject: 'Backend developer – Kartik', body, track: 'job' }).issues.some((i) => i.rule === 'no_job_post'));
  const ok = 'Hi team,\n\nCongratulations on the seed round. I would like to join your engineering team as you grow.\n\nThanks,';
  assert.ok(!checkRules({ subject: 'Backend developer – Kartik', body: ok, track: 'funded' }).issues.some((i) => i.rule === 'no_job_post'));
});

test('discovery: free sources fill both tracks; a funded startup gets a no-job-post email about what it builds', async () => {
  const stats = await discover({ sources: ['ats', 'hn', 'remote', 'funded'], mode: 'free' });
  assert.deepEqual(stats.errors, []);
  assert.equal(stats.newFunded, 1);
  const f = (await query("SELECT * FROM companies WHERE domain='ferrouslabs.example'")).rows[0];
  assert.equal(f.track, 'funded');
  assert.equal(f.funding.round, 'seed');
  assert.equal(f.funding.url, 'https://inc42.com/buzz/ferrous-labs-raises-seed/');
  assert.equal(await companyId('oldco.example'), undefined, 'stale round dropped');
  const orbitly = (await query("SELECT c.track, j.source FROM companies c JOIN job_posts j ON j.company_id=c.id WHERE c.domain='orbitly.example'")).rows[0];
  assert.deepEqual(orbitly, { track: 'job', source: 'remotive' });

  // Selection: up to N funded, the rest from job posts, best score first; the breakdown is stored.
  const ids = await selectCompanies(4, { funded: 1 });
  assert.ok(ids.includes(f.id));
  assert.equal(ids.length, 4);
  const sb = (await query('SELECT score, score_breakdown FROM companies WHERE id=$1', [f.id])).rows[0];
  assert.ok(sb.score > 0 && sb.score_breakdown.parts.length);

  await saveSettings({ researchMode: 'free' });
  await processCompany(f.id);
  const email = (await query("SELECT * FROM emails WHERE company_id=$1 AND kind='initial'", [f.id])).rows[0];
  assert.ok(email, 'email written');
  assert.ok(email.rules.passed, JSON.stringify(email.rules.issues));
  assert.doesNotMatch(email.body, /opening|posting|vacanc/i);
  // Funding news is only how the startup was found: the email is about what they build, never the round.
  assert.doesNotMatch(`${email.subject}\n${email.body}`, /round|raise|fund|investor|seed/i);
  assert.match(email.body, /inventory and billing software for steel traders/);
  const brief = (await query('SELECT brief FROM research_briefs WHERE company_id=$1', [f.id])).rows[0].brief;
  assert.ok(brief.recent.some((r) => r.source_url === f.funding.url), 'the round is a sourced fact');
  assert.equal(email.to_email, 'jobs@ferrouslabs.example', 'public address from their own careers page');
});

const alertMsg = (id, platform, file, from) => ({ id, from, subject: `${platform} job alert`, date: '2026-12-17T06:00:00Z', html: fixture(`alerts/${file}.html`) });
const ALERT_INBOX = [
  alertMsg('m1', 'linkedin', 'linkedin', 'LinkedIn Job Alerts <jobalerts-noreply@linkedin.com>'),
  alertMsg('m2', 'naukri', 'naukri', 'Naukri <jobalert@naukri.com>'),
  alertMsg('m3', 'internshala', 'internshala', 'Internshala <student@internshala.com>'),
  alertMsg('m4', 'wellfound', 'wellfound', 'Wellfound <team@wellfound.com>'),
  alertMsg('m5', 'instahyre', 'instahyre', 'Instahyre <alerts@instahyre.com>'),
  alertMsg('m6', 'cutshort', 'cutshort', 'Cutshort <jobs@cutshort.io>'),
  alertMsg('m7', 'indeed', 'indeed', 'Indeed <alert@indeed.com>'),
  alertMsg('m8', 'naukri', 'naukri-unparseable', 'Naukri <jobalert@naukri.com>'),
  { id: 'm9', from: 'Friend <friend@example.com>', subject: 'hi', date: '2026-12-17T06:00:00Z', html: '<p>personal</p>' },
];

test('job-alert parsers: each supported platform', () => {
  const expect = { linkedin: ['Backend Developer', 'Ledgerly'], naukri: ['Node.js Developer', 'Tiffinbox Labs'], internshala: ['Full Stack Developer', 'Kirana Cloud'],
    wellfound: ['Software Engineer', 'Byteforge'], instahyre: ['Python Developer', 'Quillstack'], cutshort: ['Software Developer', 'Ledgerly'], indeed: ['Junior Software Engineer', 'Tiffinbox Labs'] };
  for (const [platform, [title, company]] of Object.entries(expect)) {
    const jobs = parseAlertHtml(fixture(`alerts/${platform}.html`), { platform, received: NOW });
    assert.deepEqual([jobs[0]?.title, jobs[0]?.company], [title, company], platform);
    assert.ok(ALERT_PLATFORMS[platform].job.test(jobs[0].url));
  }
  assert.equal(parseAlertHtml(fixture('alerts/internshala.html'), { platform: 'internshala' }).length, 1, 'duplicate links to one job count once');
  assert.equal(platformOf('LinkedIn <jobalerts-noreply@linkedin.com>'), 'linkedin');
  assert.equal(platformOf('friend@example.com'), null);
  assert.match(gmailQuery(['linkedin', 'naukri']), /^newer_than:3d from:\(jobalerts-noreply@linkedin\.com OR jobs-noreply@linkedin\.com OR naukri\.com\)$/);
});

test('job alerts: read once, filtered like other posts, fallback extraction counted under alerts, links never fetched', async () => {
  const llm = createMockLlm();
  const p = useMocks({ llm, gmail: createMockGmail({ alerts: ALERT_INBOX }) });
  const settings = await getSettings();
  const stats = { newCompanies: 0, newPosts: 0, alertJobs: 0, stale: 0, suppressed: 0, domainUnverified: 0, errors: [] };
  await fromAlerts({ gmail: p.gmail, llm, settings, stats, now: NOW });
  assert.deepEqual(stats.errors, []);
  assert.equal(stats.alertEmails, 8, 'the personal email is never read');
  assert.equal(stats.alertParse.linkedin, 'code');
  const { rows: posts } = await query('SELECT j.source, j.title, c.domain FROM job_posts j JOIN companies c ON c.id=j.company_id ORDER BY j.title');
  const titles = posts.map((r) => r.title);
  assert.ok(titles.includes('Backend Developer') && titles.includes('Node.js Developer') && titles.includes('Junior Software Engineer'));
  assert.ok(!titles.some((t) => /Senior|Sales/.test(t)), 'senior and non-engineering roles filtered');
  assert.ok(posts.every((r) => r.source.startsWith('alert:')));
  // The unparseable Naukri email went to one batched Haiku call, recorded under stage "alerts".
  assert.equal(llm.calls.filter((c) => c.task === 'alert_extract').length, 1);
  assert.equal((await query("SELECT count(*)::int n FROM api_usage WHERE stage='alerts'")).rows[0].n, 1);
  assert.ok(titles.includes('Python Developer'));
  assert.ok(!p.http.calls.some((u) => /linkedin\.com|naukri\.com|indeed\.com|internshala\.com|wellfound\.com|instahyre\.com|cutshort\.io/.test(u)), 'alert links are never fetched');
  // A second run reads nothing new.
  const again = { ...stats, alertEmails: 0, newPosts: 0 };
  llm.calls.length = 0;
  await fromAlerts({ gmail: p.gmail, llm, settings, stats: again, now: NOW });
  assert.equal(again.alertEmails, 0);
  assert.equal(llm.calls.length, 0);
});

test('job alerts skip quietly until Gmail is connected', async () => {
  const llm = createMockLlm();
  const p = useMocks({ llm, gmail: createMockGmail({ alerts: ALERT_INBOX, connected: false }) });
  const stats = { errors: [] };
  await fromAlerts({ gmail: p.gmail, llm, settings: await getSettings(), stats, now: NOW });
  assert.equal(stats.alerts, 'Connect Gmail to read job alerts');
  assert.deepEqual(stats.errors, []);
});
