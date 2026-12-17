// Discovery: dedupe by domain, job filtering, HN parsing, no invented URLs from web search.
import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { discover, addCompanyManually } from '../src/pipeline/discover.js';
import { suppress } from '../src/lib/store.js';
import { normalizeDomain } from '../src/lib/domain.js';
import { createMockLlm } from '../src/providers/llm/mock.js';
import { resetDb, useMocks, closeDb, query, companyId } from './helpers.js';

beforeEach(async () => { await resetDb(); useMocks(); });
after(closeDb);

test('domain normalisation', () => {
  assert.equal(normalizeDomain('https://www.Ledgerly.example/careers'), 'ledgerly.example');
  assert.equal(normalizeDomain('jobs.ledgerly.example'), 'ledgerly.example');
  assert.equal(normalizeDomain('https://shop.example.co.in/x'), 'example.co.in');
  assert.equal(normalizeDomain('not a url'), null);
});

test('discovers matching companies from ATS boards, HN and web search', async () => {
  const stats = await discover();
  assert.deepEqual(stats.errors, []);
  const { rows } = await query('SELECT domain, source FROM companies ORDER BY domain');
  const domains = rows.map((r) => r.domain);
  for (const d of ['ledgerly.example', 'tiffinbox.example', 'kiranacloud.example', 'shiplane.example', 'medwise.example', 'byteforge.example', 'quillstack.example']) {
    assert.ok(domains.includes(d), `missing ${d}`);
  }
  assert.equal(rows.find((r) => r.domain === 'shiplane.example').source, 'hn');
  assert.equal(rows.find((r) => r.domain === 'medwise.example').source, 'web_search');
  assert.ok(!domains.includes('acme.example'), 'onsite Berlin staff role must be filtered');
  const { rows: posts } = await query('SELECT title, match_reason FROM job_posts');
  assert.ok(!posts.some((p) => /Senior|Sales Manager/.test(p.title)), 'senior and non-engineering posts filtered');
  assert.ok(posts.every((p) => p.match_reason), 'every post stores why it matches');
});

test('running discovery twice does not duplicate anything (dedupe by domain and URL)', async () => {
  await discover();
  const before = (await query('SELECT (SELECT count(*) FROM companies) AS c, (SELECT count(*) FROM job_posts) AS p')).rows[0];
  const again = await discover();
  const afterCounts = (await query('SELECT (SELECT count(*) FROM companies) AS c, (SELECT count(*) FROM job_posts) AS p')).rows[0];
  assert.deepEqual(afterCounts, before);
  assert.equal(again.newCompanies, 0);
  assert.equal(again.newPosts, 0);
});

test('manual add dedupes against discovered companies (www / subdomain variants)', async () => {
  await discover();
  const id = await companyId('ledgerly.example');
  const c = await addCompanyManually({ name: 'Ledgerly Inc', website: 'https://www.ledgerly.example/about' });
  assert.equal(c.id, id);
  assert.equal(c.created, false);
  await assert.rejects(addCompanyManually({ name: 'X', website: 'https://jobs.lever.co/x' }), /job board/);
});

test('suppressed domains are never re-added by discovery', async () => {
  await suppress('ledgerly.example', 'said no');
  await discover();
  assert.equal(await companyId('ledgerly.example'), undefined);
  await assert.rejects(addCompanyManually({ name: 'Ledgerly', website: 'ledgerly.example' }), /suppression/);
});

test('web search results whose URL was not actually returned by search are dropped', async () => {
  const llm = createMockLlm();
  const orig = llm.run;
  llm.run = async (task, opts) => {
    const out = await orig(task, opts);
    if (task === 'discover_structure') {
      out.json = { jobs: [...out.json.jobs, { company: 'Made Up Co', website: 'https://madeup.example', title: 'Backend Developer', location: 'Bengaluru', url: 'https://madeup.example/jobs/1', why: 'invented' }] };
    }
    return out;
  };
  useMocks({ llm });
  const stats = await discover({ sources: ['web'] });
  assert.equal(stats.unverified, 1);
  assert.equal(await companyId('madeup.example'), undefined);
  assert.ok(await companyId('medwise.example'));
});
