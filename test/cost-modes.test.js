// Research depth (free / lean / deep): search caps, zero searches in free mode, the cheaper fact check,
// the per-company "Deep research" endpoint and the settings field. Mock providers only: no API calls.
import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { discover } from '../src/pipeline/discover.js';
import { researchCompany, siteFactCount, stripBoilerplate, githubOrgFrom } from '../src/pipeline/research.js';
import { processCompany, runPipeline, deepResearch } from '../src/pipeline/run.js';
import { checkEmail } from '../src/pipeline/checker.js';
import { saveSettings, getSettings } from '../src/lib/store.js';
import { config, modeCaps } from '../src/config.js';
import { estimateCost } from '../src/lib/pricing.js';
import { createMockLlm } from '../src/providers/llm/mock.js';
import { createMockHttp } from '../src/providers/http/mock.js';
import { createApp } from '../src/server/app.js';
import { resetDb, useMocks, closeDb, query, companyId, stageOf } from './helpers.js';

beforeEach(async () => { await resetDb(); useMocks(); });
after(closeDb);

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
const hasSearch = (c) => (c.opts.tools || []).some((t) => t.name === 'web_search');
const searches = async () => (await query('SELECT COALESCE(SUM(web_searches),0)::int AS n FROM api_usage')).rows[0].n;
const usage = (row) => query(
  `INSERT INTO api_usage(company_id, stage, model, web_searches, web_fetches) VALUES ($1,$2,'claude-haiku-5-5',$3,$4)`,
  [row.companyId ?? null, row.stage, row.searches || 0, row.fetches || 0]);

test('the default research mode is free when RESEARCH_MODE is not set', () => {
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', "import('./src/config.js').then(({ config }) => process.stdout.write(config.defaults.researchMode))"],
    { env: { ...process.env, RESEARCH_MODE: '' }, cwd: new URL('..', import.meta.url) });
  assert.equal(String(out), 'free');
  assert.deepEqual(modeCaps('free'), { mode: 'free', searchesPerCompany: 0, searchesPerDay: 0, discoverSearchesPerDay: 0 });
  assert.equal(modeCaps('lean').searchesPerCompany, 1);
  assert.equal(modeCaps('deep').searchesPerCompany, config.limits.maxSearchesPerCompany);
});

test('free mode: research and discovery send no web_search tool and record zero searches', async () => {
  const llm = spyLlm();
  useMocks({ llm });
  await saveSettings({ researchMode: 'free' });
  const report = await runPipeline({ limit: 3, withSync: false });
  assert.equal(report.discover.mode, 'free');
  assert.match(report.discover.webSearch, /free mode makes no web searches/);
  assert.ok(llm.calls.some((c) => c.task === 'research_notes'), 'research ran');
  assert.equal(llm.calls.filter(hasSearch).length, 0, 'no request carried the web_search tool');
  assert.ok(!llm.calls.some((c) => c.task === 'discover_search'));
  assert.equal(await searches(), 0);
  // Web fetch is limited to the company's own domain (and GitHub), small pages, short notes.
  const notes = llm.calls.find((c) => c.task === 'research_notes');
  const fetch = notes.opts.tools.find((t) => t.name === 'web_fetch');
  assert.ok(fetch.allowed_domains.includes(notes.opts.input.company.domain));
  assert.ok(!fetch.allowed_domains.some((d) => /linkedin/.test(d)));
  assert.ok(fetch.max_uses <= config.limits.cheapFetchesPerCompany);
  assert.ok(fetch.max_content_tokens <= 3000);
  assert.ok(notes.opts.maxTokens <= 1500);
  assert.ok(notes.opts.prompt.length / 4 < 100_000, 'request stays far below 100k tokens');
  assert.doesNotMatch(notes.opts.prompt, /Suggested searches/);
});

test('lean mode: one search at most, only when their own pages are thin, and the caps hold', async () => {
  const llm = spyLlm();
  useMocks({ llm });
  await discover({ sources: ['ats'] });
  const id = await companyId('ledgerly.example');
  await researchCompany(id, { mode: 'lean' });
  let notes = llm.calls.find((c) => c.task === 'research_notes');
  const search = notes.opts.tools.find((t) => t.name === 'web_search');
  assert.equal(search?.max_uses, 1, 'thin site: one search allowed');
  assert.ok((await searches()) <= 1);

  // Per-company cap: that search is spent, so a second lean run gets none.
  await query("UPDATE companies SET stage='found' WHERE id=$1", [id]);
  await query("DELETE FROM events WHERE kind='research_notes'");
  await usage({ companyId: id, stage: 'research', searches: 1 });
  llm.calls.length = 0;
  await researchCompany(id, { mode: 'lean' });
  notes = llm.calls.find((c) => c.task === 'research_notes');
  assert.ok(!hasSearch(notes));

  // Daily cap: with today's lean allowance used up across companies, another company gets none either.
  const other = await companyId('tiffinbox.example');
  await usage({ stage: 'research', searches: modeCaps('lean', { dailyLimit: (await getSettings()).dailyLimit }).searchesPerDay });
  llm.calls.length = 0;
  await researchCompany(other, { mode: 'lean' });
  assert.ok(!hasSearch(llm.calls.find((c) => c.task === 'research_notes')));
});

test('lean mode skips the search when their own pages already give 2 or more dated facts', async () => {
  const llm = spyLlm();
  const http = createMockHttp({
    'https://ledgerly.example/blog': { body: '<html><head><title>Blog</title></head><body><h2>AutoMatch launch</h2><p>2 Dec 2026</p><h2>Bengaluru office</h2><p>November 14, 2026</p></body></html>' },
  });
  useMocks({ llm, http });
  await discover({ sources: ['ats'] });
  const id = await companyId('ledgerly.example');
  const r = await researchCompany(id, { mode: 'lean' });
  assert.equal(r.searches, 0);
  assert.ok(!hasSearch(llm.calls.find((c) => c.task === 'research_notes')));
  const ev = (await query("SELECT detail FROM events WHERE kind='research_notes' AND company_id=$1", [id])).rows[0].detail;
  assert.equal(ev.mode, 'lean');
  assert.ok(ev.site_facts >= 2);
  assert.match(ev.search_why, /no search needed/);
});

test('lean discovery searches once only on a thin day; free discovery never', async () => {
  const llm = spyLlm();
  useMocks({ llm });
  const thin = await discover({ sources: ['web'], mode: 'lean' });
  const call = llm.calls.find((c) => c.task === 'discover_search');
  assert.equal(call.opts.tools.find((t) => t.name === 'web_search').max_uses, 1);
  assert.ok(!thin.webSearch);
  llm.calls.length = 0;
  await discover({ sources: ['ats', 'hn', 'remote', 'funded'], mode: 'lean' });
  const busy = await discover({ sources: ['web'], mode: 'lean' });
  assert.match(busy.webSearch, /lean mode/);
  assert.ok(!llm.calls.some((c) => c.task === 'discover_search'));
  const free = await discover({ sources: ['web'], mode: 'free' });
  assert.match(free.webSearch, /free mode/);
});

test('helpers: dated facts, boilerplate and the GitHub org', () => {
  const now = new Date('2026-12-17');
  assert.equal(siteFactCount([{ kind: 'blog', text: 'Shipped 12th August, 2026. Nov. 3, 2026. 2026-10-01. Old: 3 March 2020.' }], now), 3);
  assert.equal(siteFactCount([{ kind: 'careers', text: '2 Dec 2026' }], now), 0, 'only home/about/blog/press/news/GitHub count');
  assert.deepEqual(stripBoilerplate([{ text: 'Menu\nA\nAccept all cookies' }, { text: 'Menu\nB' }, { text: 'Menu\nC' }]).map((p) => p.text), ['A', 'B', 'C']);
  assert.equal(githubOrgFrom([{ href: 'https://github.com/features' }, { href: 'https://github.com/razorpay/ifsc' }]), 'razorpay');
});

test('the paid fact check is skipped when the code checks already fail', async () => {
  const llm = spyLlm();
  useMocks({ llm });
  await saveSettings({ researchMode: 'free' });
  await discover({ sources: ['ats'] });
  const id = await companyId('ledgerly.example');
  await processCompany(id);
  const brief = (await query('SELECT brief FROM research_briefs WHERE company_id=$1', [id])).rows[0].brief;
  const company = (await query('SELECT * FROM companies WHERE id=$1', [id])).rows[0];
  llm.calls.length = 0;
  // Writing rules failed: no LLM call.
  const a = await checkEmail({ companyId: id, company, brief, subject: 'Hi', text: 'I built things.', model: 'claude-haiku-5-5', rulesPassed: false });
  assert.equal(a.passed, false);
  assert.equal(a.llm_skipped, true);
  // A grounding problem (an invented number about Kartik): no LLM call either.
  const b = await checkEmail({ companyId: id, company, brief, subject: 'Hi', text: 'I cut latency by 97% for 4,321 users.', model: 'claude-haiku-5-5' });
  assert.equal(b.passed, false);
  assert.equal(b.llm_skipped, true);
  assert.equal(llm.calls.filter((c) => c.task === 'check_email').length, 0);
  // Inside the writer: a first draft that breaks the rules is regenerated without paying for a check.
  let first = true;
  const llm2 = spyLlm({
    write_email: async (_o, run) => {
      const out = await run();
      if (first) { first = false; out.json = { ...out.json, body: out.json.body.replace('\n\n', '\n\nI am passionate about synergy. ') }; }
      return out;
    },
  });
  useMocks({ llm: llm2 });
  await query("UPDATE companies SET stage='contact_found' WHERE id=$1", [id]);
  await processCompany(id);
  assert.equal(llm2.calls.filter((c) => c.task === 'write_email').length, 2);
  assert.equal(llm2.calls.filter((c) => c.task === 'check_email').length, 1, 'only the passing draft was checked');
});

test('deep research for one company: up to 3 searches, then the email is rewritten; refused once in Gmail', async () => {
  const llm = spyLlm();
  useMocks({ llm });
  await saveSettings({ researchMode: 'free' });
  await discover({ sources: ['ats'] });
  const id = await companyId('ledgerly.example');
  await processCompany(id);
  assert.equal(await stageOf(id), 'email_ready');
  assert.equal(llm.calls.filter(hasSearch).length, 0);
  llm.calls.length = 0;
  const r = await deepResearch(id);
  assert.equal(r.research.mode, 'deep');
  const notes = llm.calls.find((c) => c.task === 'research_notes');
  assert.equal(notes.opts.tools.find((t) => t.name === 'web_search').max_uses, config.limits.maxSearchesPerCompany);
  assert.ok(llm.calls.some((c) => c.task === 'write_email'));
  assert.equal(await stageOf(id), 'email_ready');

  await query("UPDATE emails SET status='drafted' WHERE company_id=$1", [id]);
  await query("UPDATE companies SET stage='drafted' WHERE id=$1", [id]);
  await assert.rejects(deepResearch(id), /already in Gmail/);
});

test('settings API: researchMode is stored and validated, with per-mode cost hints', async () => {
  const server = createApp().listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const login = await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-requested-with': 'fetch' }, body: JSON.stringify({ password: 'test-password' }) });
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const h = { cookie, 'x-requested-with': 'fetch', 'content-type': 'application/json' };
    const s = await (await fetch(`${base}/api/settings`, { headers: h })).json();
    assert.deepEqual(s.researchModes.map((m) => m.key), ['free', 'lean', 'deep']);
    assert.ok(s.researchModes[0].perCompanyUsd < 0.005);
    assert.ok(s.researchModes[2].perCompanyUsd > s.researchModes[1].perCompanyUsd);
    assert.equal(s.alertPlatforms.length, 7);
    let r = await fetch(`${base}/api/settings`, { method: 'PUT', headers: h, body: JSON.stringify({ researchMode: 'lean', fundedPerDay: 8, alertPlatforms: ['linkedin', 'naukri'] }) });
    const saved = (await r.json()).settings;
    assert.equal(saved.researchMode, 'lean');
    assert.equal(saved.fundedPerDay, 8);
    assert.deepEqual(saved.alertPlatforms, ['linkedin', 'naukri']);
    r = await fetch(`${base}/api/settings`, { method: 'PUT', headers: h, body: JSON.stringify({ researchMode: 'expensive' }) });
    assert.equal(r.status, 400);

    await discover({ sources: ['ats'] });
    const id = await companyId('ledgerly.example');
    r = await fetch(`${base}/api/companies/${id}/deep-research`, { method: 'POST', headers: h });
    assert.equal(r.status, 202);
    const body = await r.json();
    assert.ok(body.estimate_usd > 0.03);
  } finally {
    server.close();
  }
});

test('cost estimates: free is under half a cent per company', () => {
  assert.ok(estimateCost('free', 25).perCompanyUsd < 0.005);
  assert.ok(estimateCost('lean', 25).perCompanyUsd < 0.015);
  assert.ok(estimateCost('deep', 25).perCompanyUsd > 0.03);
});
