// Regressions from the first live run: aggregator domains, search/fetch budgets, concurrent runs,
// contacts seen only via search, large ATS boards, brief size.
import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { discover } from '../src/pipeline/discover.js';
import { researchCompany, capBrief, BRIEF_CAPS } from '../src/pipeline/research.js';
import { findContact } from '../src/pipeline/contact.js';
import { processCompany } from '../src/pipeline/run.js';
import { resolveDomain, repairDomains, setCompanyDomain, domainMatchesName } from '../src/pipeline/domains.js';
import { isPlatformHost } from '../src/lib/domain.js';
import { config } from '../src/config.js';
import { createMockLlm } from '../src/providers/llm/mock.js';
import { createMockHttp } from '../src/providers/http/mock.js';
import { resetDb, useMocks, closeDb, query, companyId, stageOf } from './helpers.js';

beforeEach(async () => { await resetDb(); useMocks(); });
after(closeDb);

// Mock LLM that records every call's options.
function spyLlm(patch = {}) {
  const llm = createMockLlm();
  const orig = llm.run.bind(llm);
  llm.calls = [];
  llm.run = async (task, opts) => {
    llm.calls.push({ task, opts });
    if (patch[task]) return patch[task](opts, () => orig(task, opts));
    return orig(task, opts);
  };
  return llm;
}

const usage = (row) => query(
  `INSERT INTO api_usage(company_id, stage, model, web_searches, web_fetches) VALUES ($1,$2,'claude-haiku-5-5',$3,$4)`,
  [row.companyId ?? null, row.stage, row.searches || 0, row.fetches || 0]);

test('job boards and aggregators are never a company domain', () => {
  for (const h of ['weekday.works', 'https://www.hirastra.com/job/1', 'careersat.tech', 'jobs.lever.co', 'boards.greenhouse.io',
    'jobs.ashbyhq.com', 'www.naukri.com', 'cutshort.io', 'unstop.com', 'in.linkedin.com', 'wellfound.com', 'iimjobs.com']) {
    assert.equal(isPlatformHost(h), true, h);
  }
  for (const h of ['paytm.com', 'quickhyre.ai', 'freshworks.com', 'razorpay.com']) assert.equal(isPlatformHost(h), false, h);
  assert.ok(domainMatchesName('paytm.com', 'Paytm'));
  assert.ok(domainMatchesName('quickhyre.ai', 'Quickhyre AI'));
  assert.ok(domainMatchesName('astranova.in', 'Astranova Mobility'));
  assert.ok(!domainMatchesName('weekday.works', 'Astranova Mobility'));
});

test('a web-search post on an aggregator is parked as domain_unverified, never researched under the board domain', async () => {
  const post = 'https://www.weekday.works/jobs/backend-engineer-astranova';
  const llm = spyLlm({
    discover_search: async (_o, run) => ({ ...(await run()), sources: [{ url: post, title: 'Backend Engineer', kind: 'search' }] }),
    discover_structure: async () => ({ json: { jobs: [{ company: 'Astranova Mobility', website: 'https://www.weekday.works', title: 'Backend Engineer (Fresher)', location: 'Bengaluru', url: post, why: 'fresher backend role' }] }, usage: {} }),
  });
  useMocks({ llm });
  const stats = await discover({ sources: ['web'] });
  assert.equal(stats.domainUnverified, 1);
  const { rows } = await query("SELECT id, domain, stage FROM companies WHERE name='Astranova Mobility'");
  assert.equal(rows.length, 1);
  assert.equal(rows[0].domain, null);
  assert.equal(rows[0].stage, 'domain_unverified');
  assert.equal((await query('SELECT count(*)::int n FROM companies WHERE domain=$1', ['weekday.works'])).rows[0].n, 0);
  // Not picked by the pipeline and research refuses it.
  assert.equal(await processCompany(rows[0].id), 'domain_unverified');
  await assert.rejects(researchCompany(rows[0].id), /website not verified/);
});

test('the real domain is resolved from a link on the job post page, for free', async () => {
  const post = 'https://hirastra.example-board.com/jobs/42';
  useMocks({ http: createMockHttp({ [post]: { body: '<html><body><a href="https://www.hirastra.com/">Board</a> Apply at <a href="https://paytm.com/careers">Paytm careers</a></body></html>' } }) });
  const r = await resolveDomain({ name: 'Paytm', website: 'https://hirastra.com', postUrl: post });
  assert.equal(r.domain, 'paytm.com');
  assert.match(r.how, /link on the job post/);
});

test('repair moves companies off aggregator domains and clears what was built on the wrong site', async () => {
  const bad = (await query(`INSERT INTO companies(name, domain, website, source, stage) VALUES ('Astranova Mobility','weekday.works','https://www.weekday.works','web_search','no_contact') RETURNING id`)).rows[0].id;
  await query(`INSERT INTO fetched_pages(company_id, url, status, text, emails) VALUES ($1,'https://www.weekday.works',200,'x','{}')`, [bad]);
  await query(`INSERT INTO research_briefs(company_id, brief, sources, dropped, model) VALUES ($1,'{}','[]','[]','m')`, [bad]);
  const known = (await query(`INSERT INTO companies(name, domain, website, source) VALUES ('Paytm','paytm.com','https://paytm.com','ats:lever') RETURNING id`)).rows[0].id;
  const dup = (await query(`INSERT INTO companies(name, domain, website, source) VALUES ('Paytm','hirastra.com','https://hirastra.com','web_search') RETURNING id`)).rows[0].id;
  await query(`INSERT INTO job_posts(company_id, url, title, location, source) VALUES ($1,'https://hirastra.com/j/1','Backend Developer','Noida','web_search')`, [dup]);

  const report = await repairDomains();
  assert.equal(report.unverified.length, 1);
  assert.equal(report.merged.length, 1);
  assert.equal(await stageOf(bad), 'domain_unverified');
  assert.equal((await query('SELECT count(*)::int n FROM fetched_pages WHERE company_id=$1', [bad])).rows[0].n, 0);
  assert.equal((await query('SELECT count(*)::int n FROM research_briefs WHERE company_id=$1', [bad])).rows[0].n, 0);
  assert.equal((await query('SELECT count(*)::int n FROM companies WHERE id=$1', [dup])).rows[0].n, 0);
  assert.equal((await query("SELECT company_id FROM job_posts WHERE url='https://hirastra.com/j/1'")).rows[0].company_id, known);

  // Kartik sets the website by hand; research can start.
  await assert.rejects(setCompanyDomain(bad, { website: 'https://cutshort.io/company/astranova' }), /job board/);
  await setCompanyDomain(bad, { website: 'https://astranova.example', how: 'test' });
  assert.equal(await stageOf(bad), 'found');
});

test('research never goes past the per-company search and fetch budgets, across attempts', async () => {
  const llm = spyLlm();
  useMocks({ llm });
  await discover({ sources: ['ats'] });
  const id = await companyId('ledgerly.example');
  await usage({ companyId: id, stage: 'research', searches: 2, fetches: 0 });
  await researchCompany(id);
  const notes = llm.calls.find((c) => c.task === 'research_notes');
  const search = notes.opts.tools.find((t) => t.name === 'web_search');
  assert.equal(search.max_uses, config.limits.maxSearchesPerCompany - 2);
  const pages = (await query('SELECT count(*)::int n FROM fetched_pages WHERE company_id=$1', [id])).rows[0].n;
  const fetch = notes.opts.tools.find((t) => t.name === 'web_fetch');
  assert.equal(fetch?.max_uses ?? 0, Math.max(0, config.limits.maxFetchesPerCompany - pages));
  assert.ok(notes.opts.maxTokens <= 3000);
  const structure = llm.calls.find((c) => c.task === 'research_structure');
  assert.equal(structure.opts.thinking, false);

  // Budget used up: a second research run gets no search tool at all.
  await query("UPDATE companies SET stage='found' WHERE id=$1", [id]);
  await usage({ companyId: id, stage: 'research', searches: 5 });
  llm.calls.length = 0;
  await researchCompany(id);
  const again = llm.calls.find((c) => c.task === 'research_notes');
  assert.ok(!again.opts.tools.some((t) => t.name === 'web_search'));
});

test('notes from a failed attempt are reused instead of paying for the searches again', async () => {
  let fail = true;
  const llm = spyLlm({
    research_structure: async (_o, run) => { if (fail) { fail = false; throw new Error('research_structure: output hit max_tokens'); } return run(); },
  });
  useMocks({ llm });
  await discover({ sources: ['ats'] });
  const id = await companyId('ledgerly.example');
  await assert.rejects(researchCompany(id));
  await researchCompany(id);
  assert.equal(llm.calls.filter((c) => c.task === 'research_notes').length, 1);
  assert.equal(await stageOf(id), 'researched');
});

test('discovery web search has a daily cap counted from recorded usage', async () => {
  const llm = spyLlm();
  useMocks({ llm });
  await usage({ stage: 'discover', searches: 3 });
  const stats = await discover({ sources: ['web'] });
  assert.match(stats.webSearch, /already used today/);
  assert.equal(llm.calls.filter((c) => c.task === 'discover_search').length, 0);
});

test('two processes cannot research the same company at the same time', async () => {
  const llm = spyLlm();
  useMocks({ llm });
  await discover({ sources: ['ats'] });
  const id = await companyId('ledgerly.example');
  const [a, b] = await Promise.all([processCompany(id), processCompany(id)]);
  assert.ok([a, b].includes('busy'), `expected one run to be refused, got ${a} / ${b}`);
  assert.equal(llm.calls.filter((c) => c.task === 'research_notes').length, 1);
});

test('an own-domain address seen only on LinkedIn (via search) is accepted, marked, and LinkedIn is not fetched', async () => {
  const llm = spyLlm({
    research_notes: async (_o, run) => {
      const out = await run();
      return { ...out, sources: [...out.sources, { url: 'https://www.linkedin.com/in/some-recruiter/', title: 'Recruiter', kind: 'search' }] };
    },
    research_structure: async (_o, run) => {
      const out = await run();
      out.json.contacts = [
        { email: 'career@kiranacloud.example', name: null, role: null, source_url: 'https://www.linkedin.com/in/some-recruiter/' },
        { email: 'someone@gmail.com', name: null, role: null, source_url: 'https://www.linkedin.com/in/some-recruiter/' },
      ];
      return out;
    },
  });
  const http = createMockHttp();
  useMocks({ llm, http });
  await discover({ sources: ['ats', 'hn', 'web'] });
  const id = await companyId('kiranacloud.example');
  await researchCompany(id);
  const r = await findContact(id);
  assert.equal(r.status, 'contact_found');
  assert.equal(r.contact.email, 'career@kiranacloud.example');
  assert.equal(r.contact.source_kind, 'seen_in_search');
  assert.ok(!http.calls.some((u) => /linkedin\.com/.test(u)), 'LinkedIn must never be fetched');
  const { rows } = await query("SELECT email FROM contacts WHERE company_id=$1", [id]);
  assert.ok(!rows.some((x) => x.email === 'someone@gmail.com'));
});

test('one broken or oversized ATS board does not stop the others', async () => {
  const http = createMockHttp();
  const orig = http.getJson.bind(http);
  http.getJson = async (url) => {
    if (/ledgerly/.test(url)) throw new Error(`GET ${url}: response larger than 25 MB, board skipped`);
    return orig(url);
  };
  useMocks({ http });
  const stats = await discover({ sources: ['ats'] });
  assert.equal(stats.errors.length, 1);
  assert.match(stats.errors[0], /board skipped/);
  assert.ok(await companyId('tiffinbox.example'));
});

test('briefs are capped to what the writer needs', () => {
  const many = (n) => Array.from({ length: n }, (_, i) => ({ text: `f${i}`, source_url: 'https://x.example' }));
  const out = capBrief({ recent: many(10), tech_stack: many(20), hooks: many(6), contacts: many(9), people: many(9) });
  for (const [k, n] of Object.entries(BRIEF_CAPS)) assert.equal(out[k].length, n);
});
