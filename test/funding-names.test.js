// Funded-track company names come from news headlines, parsed in code. These are real headlines that produced
// bad names ("DeepSeek reportedly", "Y Combinator-backed Firstwork", a roundup mashed into one name ...).
import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { parseFundingHeadlines, parseFundingHeadline, cleanCompanyName, rejectReason } from '../src/sources/funding.js';
import { cleanFundedNames, discover } from '../src/pipeline/discover.js';
import { resetDb, useMocks, closeDb, query } from './helpers.js';

beforeEach(async () => { await resetDb(); useMocks(); });
after(closeDb);

const names = (title) => parseFundingHeadlines(title).map((x) => x.company);

test('good headlines give the startup name, amount, round and lead investor', () => {
  assert.deepEqual(parseFundingHeadline('Unmannd raises ₹47.65 Cr seed led by Accel'), { company: 'Unmannd', amount: '₹47.65 Cr', round: 'seed', investors: 'Accel' });
  assert.deepEqual(names('Jewelbox raises $3.9 Mn'), ['Jewelbox']);
  assert.deepEqual(names('D2C Jewellery Brand Jewelbox Raises $3.9 Mn To Scale Store Network'), ['Jewelbox']);
  assert.deepEqual(names('Cargo Drone Maker Unmannd Raises ₹47.65 Crore in Accel-Led Seed Round'), ['Unmannd']);
  assert.deepEqual(names('Data security startup Matters.AI raises ₹115 crore in pre-Series A round'), ['Matters.AI']);
  assert.deepEqual(names('Clinics On Cloud raises $12.5 mn series A funding from Dubai-based investors'), ['Clinics On Cloud'], 'a health SaaS is tech');
  assert.deepEqual(names('Curium raises $9 mn seed funding led by General Catalyst, Nexus Venture Partners'), ['Curium']);
});

test('prefixes and trailing words are stripped: "Y Combinator-backed", "Bengaluru-based", "to", "reportedly"', () => {
  assert.deepEqual(names('Y Combinator-backed Firstwork raises $15 million Series A, takes total funding to $20 million'), ['Firstwork']);
  assert.deepEqual(names('Y Combinator backed Kara raises $8.2M in seed funding'), ['Kara']);
  assert.deepEqual(names('YC-backed Zeno raises $3M seed'), ['Zeno']);
  assert.deepEqual(names('Hyderabad-based Trefoil Packaging raises Rs 300 Cr'), ['Trefoil Packaging']);
  assert.deepEqual(names('Fintech startup Vegapay to raise Rs 38.4 Cr in Series A funding round led by Prosus'), ['Vegapay']);
  assert.deepEqual(names('EXCLUSIVE: Kite raises $2M seed'), ['Kite']);
  assert.equal(cleanCompanyName('Vegapay to'), 'Vegapay');
  assert.equal(cleanCompanyName('DeepSeek reportedly'), null, 'big company once the trailing word is gone');
});

test('roundups are split into separate companies, or dropped when a name cannot be split cleanly', () => {
  assert.deepEqual(names('Funding Wrap: Matters.AI, Vegapay, Green Aero raise fresh capital'), ['Matters.AI', 'Vegapay', 'Green Aero']);
  assert.deepEqual(names('Funding Wrap: Live2.ai, Rotoris, CHOSEN raise fresh capital'), ['Live2.ai', 'Rotoris'], 'CHOSEN is an all-caps marker word');
  assert.deepEqual(names('Startup News: VyomIC Raises $11.5M, SpaceRelays Gets ₹8.58 Cr'), ['VyomIC', 'SpaceRelays']);
  const split = parseFundingHeadlines('Funding Wrap: Matters.AI, Vegapay, Green Aero raise fresh capital');
  assert.ok(split.every((x) => x.amount === null && x.round === null && x.roundup), 'a shared headline gives no per-company amount');
  assert.deepEqual(names('Funding Wrap: Live2.ai, some lowercase thing, Rotoris raise fresh capital'), [], 'dropped, not guessed');
  assert.deepEqual(names('Indian startups raised $300 Mn this week'), []);
});

test('generic phrases, rumours, big established companies and non-tech businesses are dropped', () => {
  for (const t of [
    'DeepSeek reportedly raises $15B days after US restrictions',
    'DeepSeek raises $15B',
    'OpenAI raises $40B in new funding',
    'Tata Digital raises Rs 500 Cr',
    'Bengaluru startup raises $75 million to develop reusable rockets',
    'Indian startup raises $5M in seed funding',
    'Edtech platform raises $2M seed',
    'Jagruti Rehabilitation Centre raises ₹28 Cr series A funding led by Alkemi',
    'Unify Foodworks raises ₹5 crore seed funding to expand Moe\'s and Carvel in India',
    'City Hospital raises Rs 50 Cr in growth round',
    'Acme in talks to raise $20M Series A',
  ]) assert.deepEqual(names(t), [], t);
  assert.match(rejectReason('DeepSeek reportedly raises $15B days after US restrictions'), /rumour/);
  assert.match(rejectReason('DeepSeek raises $15B'), /large established company/);
  assert.match(rejectReason('Bengaluru startup raises $75 million to develop reusable rockets'), /description, not a company name/);
  assert.match(rejectReason('Jagruti Rehabilitation Centre raises ₹28 Cr series A funding led by Alkemi'), /not a tech business/);
});

async function funded(name, title, { domain = null, stage = domain ? 'found' : 'domain_unverified' } = {}) {
  const { rows: [r] } = await query(
    `INSERT INTO companies(name, domain, website, source, stage, track, funding) VALUES ($1,$2,$3,'funding:Google News',$4,'funded',$5) RETURNING id`,
    [name, domain, domain ? `https://${domain}` : null, stage, JSON.stringify({ title, url: 'https://news.example/a' })]);
  return Number(r.id);
}

test('cleanup: bad names are skipped with a reason or renamed, never deleted; emailed companies are left alone', async () => {
  const ids = {
    deepseek: await funded('DeepSeek reportedly', 'DeepSeek reportedly raises $15B days after US restrictions'),
    kara: await funded('Y Combinator backed Kara', 'Y Combinator backed Kara raises $8.2M in seed funding'),
    firstworkDup: await funded('Y Combinator-backed Firstwork', 'Y Combinator-backed Firstwork raises $15 million Series A, takes total funding to $20 million'),
    firstwork: await funded('Firstwork', 'Firstwork Raises $15 Mn In Series A Round Led By Earlybird Venture Capital', { domain: 'firstwork.example' }),
    roundup: await funded('Matters.AI Vegapay Green Aero', 'Funding Wrap: Matters.AI, Vegapay, Green Aero raise fresh capital'),
    bengaluru: await funded('Bengaluru startup', 'Bengaluru startup raises $75 million to develop reusable rockets'),
    jagruti: await funded('Jagruti Rehabilitation Centre', 'Jagruti Rehabilitation Centre raises ₹28 Cr series A funding led by Alkemi'),
    good: await funded('Unmannd', 'Cargo Drone Maker Unmannd Raises ₹47.65 Crore in Accel-Led Seed Round', { domain: 'unmannd.example' }),
    emailed: await funded('Creme Castle', 'Dessert brand Creme Castle raises $5M in Series A led by Sharrp Ventures', { domain: 'cremecastle.example', stage: 'email_ready' }),
  };
  await query(`INSERT INTO emails(company_id, kind, to_email, subject, body) VALUES ($1,'initial','hi@cremecastle.example','s','b')`, [ids.emailed]);

  const dry = await cleanFundedNames({ dryRun: true });
  assert.equal((await query("SELECT count(*)::int AS n FROM companies WHERE stage='skipped'")).rows[0].n, 0, 'dry run changes nothing');
  assert.equal(dry.skipped.length, 5);

  const r = await cleanFundedNames();
  const row = async (id) => (await query('SELECT name, stage FROM companies WHERE id=$1', [id])).rows[0];
  assert.deepEqual(await row(ids.kara), { name: 'Kara', stage: 'domain_unverified' });
  for (const k of ['deepseek', 'firstworkDup', 'roundup', 'bengaluru', 'jagruti']) assert.equal((await row(ids[k])).stage, 'skipped', k);
  assert.deepEqual(await row(ids.good), { name: 'Unmannd', stage: 'found' });
  assert.deepEqual(await row(ids.emailed), { name: 'Creme Castle', stage: 'email_ready' }, 'has an email: reported, not changed');
  assert.deepEqual(r.keptWithEmail.map((x) => x.id), [ids.emailed]);
  assert.equal((await query('SELECT count(*)::int AS n FROM companies')).rows[0].n, 9, 'no rows deleted');
  const ev = (await query("SELECT detail FROM events WHERE company_id=$1 AND kind='stage' ORDER BY id DESC LIMIT 1", [ids.firstworkDup])).rows[0].detail;
  assert.equal(ev.stage, 'skipped');
  assert.match(ev.reason, new RegExp(`duplicate of company #${ids.firstwork}`));
  assert.match((await query("SELECT detail FROM events WHERE company_id=$1 AND kind='stage'", [ids.deepseek])).rows[0].detail.reason, /rumour/);
  assert.equal((await query("SELECT count(*)::int AS n FROM events WHERE company_id=$1 AND kind='renamed'", [ids.kara])).rows[0].n, 1);

  const again = await cleanFundedNames();
  assert.deepEqual([again.renamed.length, again.skipped.length], [0, 0], 'idempotent');
});

test('discovery never re-adds a company whose name was skipped', async () => {
  await funded('Ferrous Labs', 'Ferrous Labs Raises Rs 12 Cr In Seed Round Led By Blume Ventures', { stage: 'skipped' });
  const stats = await discover({ sources: ['funded'], mode: 'free' });
  assert.equal(stats.skippedBefore, 1);
  assert.equal(stats.newFunded, 0);
  assert.equal((await query("SELECT count(*)::int AS n FROM companies WHERE lower(name)='ferrous labs'")).rows[0].n, 1);
});
