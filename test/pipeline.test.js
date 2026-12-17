// Stage transitions, sourced research, public-only contacts, robots.txt, idempotent resume of a run.
import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { discover } from '../src/pipeline/discover.js';
import { researchCompany } from '../src/pipeline/research.js';
import { findContact } from '../src/pipeline/contact.js';
import { processCompany, runPipeline } from '../src/pipeline/run.js';
import { createMockLlm } from '../src/providers/llm/mock.js';
import { createMockHttp } from '../src/providers/http/mock.js';
import { resetDb, useMocks, closeDb, query, companyId, stageOf } from './helpers.js';

beforeEach(async () => { await resetDb(); useMocks(); await discover(); });
after(closeDb);

test('a company moves found -> researched -> contact_found -> email_ready', async () => {
  const id = await companyId('ledgerly.example');
  assert.equal(await stageOf(id), 'found');
  await researchCompany(id);
  assert.equal(await stageOf(id), 'researched');
  await findContact(id);
  assert.equal(await stageOf(id), 'contact_found');
  assert.equal(await processCompany(id), 'email_ready');
  const { rows: [e] } = await query(`SELECT * FROM emails WHERE company_id=$1`, [id]);
  assert.equal(e.to_email, 'careers@ledgerly.example');
  assert.equal(e.status, 'ready');
  const { rows: events } = await query(`SELECT detail->>'stage' AS s FROM events WHERE company_id=$1 AND kind='stage' ORDER BY id`, [id]);
  assert.deepEqual(events.map((r) => r.s), ['researched', 'contact_found', 'email_ready']);
});

test('every fact in the brief carries a source URL that was actually seen', async () => {
  const id = await companyId('ledgerly.example');
  const { brief } = await researchCompany(id);
  const facts = [brief.what_they_build, brief.who_for, ...brief.recent, ...brief.tech_stack, ...brief.hooks];
  assert.ok(facts.length >= 4);
  for (const f of facts) assert.match(f.source_url, /^https:\/\//);
  assert.ok(brief.recent.some((r) => /AutoMatch/.test(r.text)));
  assert.equal(brief.linkedin_url, 'https://www.linkedin.com/company/ledgerly-example');
});

test('facts with a source URL nobody saw are thrown away', async () => {
  const llm = createMockLlm();
  const orig = llm.run;
  llm.run = async (task, opts) => {
    const out = await orig(task, opts);
    if (task === 'research_structure') out.json.recent.push({ text: 'raised a $50M Series C', date: '2026-12-01', source_url: 'https://invented.example/news' });
    return out;
  };
  useMocks({ llm });
  const id = await companyId('ledgerly.example');
  const { brief, dropped } = await researchCompany(id);
  assert.ok(!brief.recent.some((r) => /Series C/.test(r.text)));
  assert.ok(dropped.some((d) => /Series C/.test(d.text)));
});

test('no public address -> no_contact with the careers page link, and no email is written', async () => {
  const id = await companyId('kiranacloud.example');
  assert.equal(await processCompany(id), 'no_contact');
  const { rows: [c] } = await query('SELECT careers_url FROM companies WHERE id=$1', [id]);
  assert.match(c.careers_url, /kiranacloud\.example\/careers/);
  const { rowCount } = await query('SELECT 1 FROM emails WHERE company_id=$1', [id]);
  assert.equal(rowCount, 0);
});

test('contacts are only addresses literally published on a page; support/sales/press are skipped', async () => {
  const id = await companyId('ledgerly.example');
  await researchCompany(id);
  await findContact(id);
  const { rows } = await query('SELECT email, source_url, source_kind, is_primary FROM contacts WHERE company_id=$1 ORDER BY score DESC', [id]);
  assert.deepEqual(rows.map((r) => r.email), ['careers@ledgerly.example']);
  assert.equal(rows[0].source_kind, 'careers_page');
  assert.match(rows[0].source_url, /\/careers$/);
});

test('a named recruiter from a public page is preferred and used in the greeting', async () => {
  const id = await companyId('shiplane.example');
  assert.equal(await processCompany(id), 'email_ready');
  const { rows: [k] } = await query('SELECT * FROM contacts WHERE company_id=$1 AND is_primary', [id]);
  assert.equal(k.email, 'priya@shiplane.example');
  assert.equal(k.name, 'Priya Nair');
  const { rows: [e] } = await query('SELECT body FROM emails WHERE company_id=$1', [id]);
  assert.match(e.body, /^Hi Priya,/);
});

test('an address the research LLM reports but that is not on the cited page is rejected (never guessed)', async () => {
  const llm = createMockLlm();
  const orig = llm.run;
  llm.run = async (task, opts) => {
    const out = await orig(task, opts);
    if (task === 'research_structure') out.json.contacts = [{ email: 'hr@kiranacloud.example', name: null, role: null, source_url: 'https://kiranacloud.example/careers' }];
    return out;
  };
  useMocks({ llm });
  const id = await companyId('kiranacloud.example');
  await researchCompany(id);
  const r = await findContact(id);
  assert.equal(r.status, 'no_contact');
  const { rows } = await query(`SELECT detail FROM events WHERE company_id=$1 AND kind='contact_rejected'`, [id]);
  assert.equal(rows[0].detail.email, 'hr@kiranacloud.example');
});

test('robots.txt disallowed pages are not fetched', async () => {
  const http = createMockHttp({ 'https://ledgerly.example/robots.txt': { body: 'User-agent: *\nDisallow: /careers\n' } });
  useMocks({ http });
  const id = await companyId('ledgerly.example');
  await researchCompany(id);
  const { rows } = await query('SELECT url FROM fetched_pages WHERE company_id=$1', [id]);
  assert.ok(!rows.some((r) => r.url.includes('/careers')));
  const { rowCount } = await query(`SELECT 1 FROM events WHERE company_id=$1 AND kind='robots_blocked'`, [id]);
  assert.ok(rowCount >= 1);
});

test('the pipeline respects the limit and resumes where it stopped', async () => {
  const first = await runPipeline({ limit: 2, withDiscover: false });
  assert.equal(first.processed.length, 2);
  const done1 = (await query(`SELECT count(*)::int AS n FROM companies WHERE stage NOT IN ('found')`)).rows[0].n;
  assert.equal(done1, 2);
  const second = await runPipeline({ limit: 2, withDiscover: false });
  assert.equal(second.processed.length, 2);
  const ids = new Set([...first.processed, ...second.processed].map((p) => p.id));
  assert.equal(ids.size, 4, 'second run picks new companies, not the finished ones');
});

test('a failing stage records the error and does not advance', async () => {
  const llm = createMockLlm();
  llm.run = async () => { throw new Error('API down'); };
  useMocks({ llm });
  const id = await companyId('ledgerly.example');
  assert.equal(await processCompany(id), 'error');
  const { rows: [c] } = await query('SELECT stage, attempts, last_error FROM companies WHERE id=$1', [id]);
  assert.equal(c.stage, 'found');
  assert.equal(c.attempts, 1);
  assert.match(c.last_error, /API down/);
});
