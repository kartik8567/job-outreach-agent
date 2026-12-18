// Rewrites the first email of the given companies in the current style, replacing the stored unsent version.
// No Gmail draft is created and nothing is sent.
//   npm run rewrite -- --companies 8,5,72 [--max-usd 0.03] [--max-tokens 6000] [--founders] [--out /tmp/rewrite]
// --founders looks for a founder / CEO / CTO again first: the company's pages already stored by research and its
// public GitHub org (no model calls). A founder's own published address replaces the contact, with its proof URL;
// a named founder without one is greeted by name at the current company inbox. Otherwise the contact is kept.
// --founders-only does just that, with no rewrite and no model call.
// Model calls are recorded in api_usage. Before each attempt (writer + checker, each capped at MAX_TOKENS output
// tokens) the script checks that the worst case still fits under --max-usd.
import fs from 'node:fs';
import path from 'node:path';
import { pool, query } from '../src/db/pool.js';
import { writeEmail } from '../src/pipeline/writer.js';
import { findFounders, leadFounder } from '../src/pipeline/founders.js';
import { githubOrgFrom } from '../src/pipeline/research.js';
import { getSettings, logEvent } from '../src/lib/store.js';
import { costUsd } from '../src/lib/pricing.js';
import { normalizeDomain } from '../src/lib/domain.js';
import { signature, loadProfile } from '../src/lib/profile.js';
import { splitSignature, wordCount } from '../src/pipeline/rules.js';

const MAX_TOKENS = Number(process.argv.includes('--max-tokens') ? process.argv[process.argv.indexOf('--max-tokens') + 1] : 6000);
// Inputs run about 2,000 to 4,000 tokens per call; the worst case assumes 8,000.
const WORST_INPUT = 8000;
const args = process.argv.slice(2);
const arg = (name) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : null; };

async function refreshFounder(companyId) {
  const { rows: [company] } = await query('SELECT * FROM companies WHERE id=$1', [companyId]);
  const { rows: pages } = await query('SELECT url, emails, text FROM fetched_pages WHERE company_id=$1 AND status=200', [companyId]);
  const { rows: posts } = await query('SELECT url, description FROM job_posts WHERE company_id=$1', [companyId]);
  const { rows: [rb] } = await query('SELECT brief FROM research_briefs WHERE company_id=$1', [companyId]);
  const own = pages.filter((p) => normalizeDomain(p.url) === company.domain || /^https:\/\/github\.com\//.test(p.url));
  const org = /github\.com\/([A-Za-z0-9-]+)\/?$/i.exec(company.github_url || '')?.[1] || githubOrgFrom(pages.map((p) => ({ href: p.url })));
  const people = await findFounders({ company, pages: own, posts, researchPeople: rb?.brief?.people || [], githubOrg: org || null });
  // Derived data: people no longer found (a parser fix, a page change) are removed.
  await query('DELETE FROM company_people WHERE company_id=$1 AND NOT (lower(name) = ANY($2::text[]))', [companyId, people.map((f) => f.name.toLowerCase())]);
  for (const f of people) {
    await query(
      `INSERT INTO company_people(company_id, name, role, source_url, github_login, email, email_source_url) VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (company_id, lower(name)) DO UPDATE SET role=EXCLUDED.role, source_url=EXCLUDED.source_url,
         github_login=COALESCE(EXCLUDED.github_login, company_people.github_login), email=COALESCE(EXCLUDED.email, company_people.email),
         email_source_url=COALESCE(EXCLUDED.email_source_url, company_people.email_source_url)`,
      [companyId, f.name, f.role, f.source_url, f.github_login || null, f.email || null, f.email_source_url || null]);
  }
  const withEmail = leadFounder(people.filter((p) => p.email && p.email_source_url));
  const lead = withEmail || leadFounder(people);
  const { rows: [current] } = await query('SELECT * FROM contacts WHERE company_id=$1 AND is_primary', [companyId]);
  if (withEmail) {
    await query(
      `INSERT INTO contacts(company_id, email, name, role, source_url, source_kind, score, contact_type, greet_name) VALUES ($1,$2,$3,$4,$5,$6,120,'founder',NULL)
       ON CONFLICT (company_id, email) DO UPDATE SET name=EXCLUDED.name, role=EXCLUDED.role, source_url=EXCLUDED.source_url,
         source_kind=EXCLUDED.source_kind, score=EXCLUDED.score, contact_type='founder', greet_name=NULL`,
      [companyId, withEmail.email, withEmail.name, withEmail.role, withEmail.email_source_url, withEmail.email_kind || 'company_site']);
    await query('UPDATE contacts SET is_primary = (email = $2) WHERE company_id=$1', [companyId, withEmail.email]);
    await logEvent(companyId, 'contact_founder', { email: withEmail.email, source_url: withEmail.email_source_url });
    return { github_org: org || null, people: people.map((p) => `${p.name} (${p.role})`), result: `founder's own address ${withEmail.email}`, proof: withEmail.email_source_url };
  }
  if (lead && current && current.contact_type !== 'founder' && !current.name) {
    await query('UPDATE contacts SET contact_type=COALESCE(contact_type, \'company\'), greet_name=$2 WHERE id=$1', [current.id, lead.name]);
    return { github_org: org || null, people: people.map((p) => `${p.name} (${p.role})`), result: `kept ${current.email}, greets ${lead.name} (${lead.role}, ${lead.source_url})` };
  }
  if (!lead && current?.greet_name) await query('UPDATE contacts SET greet_name=NULL WHERE id=$1', [current.id]);
  return { github_org: org || null, people: people.map((p) => `${p.name} (${p.role})`), result: `kept ${current?.email || 'no contact'}; no founder address published` };
}

async function main() {
  const ids = String(arg('companies') || '').split(',').map(Number).filter((x) => Number.isInteger(x) && x > 0);
  if (!ids.length) throw new Error('--companies 1,2,3 is required');
  const maxUsd = Number(arg('max-usd') || 0.03);
  if (!(maxUsd > 0 && maxUsd <= 0.5)) throw new Error('--max-usd must be between 0 and 0.5');
  const outDir = arg('out');
  const { rows: [start] } = await query('SELECT COALESCE(max(id), 0)::bigint AS id FROM api_usage');
  const spent = async () => (await query('SELECT * FROM api_usage WHERE id > $1', [start.id])).rows.reduce((s, r) => s + costUsd(r), 0);
  const settings = await getSettings();
  const worstAttempt = costUsd({ model: settings.models.writer, input_tokens: WORST_INPUT, output_tokens: MAX_TOKENS })
    + costUsd({ model: settings.models.checker, input_tokens: WORST_INPUT, output_tokens: MAX_TOKENS });
  const canSpend = async () => (await spent()) + worstAttempt <= maxUsd;
  const sig = signature(loadProfile());

  const results = [];
  for (const id of ids) {
    const { rows: [old] } = await query(`SELECT id, status, send_state, gmail_draft_id, subject FROM emails WHERE company_id=$1 AND kind='initial'`, [id]);
    const r = { company_id: id, old_subject: old?.subject || null, old_gmail_draft_id: old?.gmail_draft_id || null };
    try {
      if (old && (old.status !== 'ready' || old.send_state)) throw new Error(`email ${old.id} is ${old.status}${old.send_state ? `/${old.send_state}` : ''}; not rewritten`);
      if (args.includes('--founders') || args.includes('--founders-only')) r.founder = await refreshFounder(id);
      if (args.includes('--founders-only')) { results.push(r); continue; }
      const e = await writeEmail(id, { force: true, maxTokens: MAX_TOKENS, canSpend });
      const { rows: [co] } = await query('SELECT name, track FROM companies WHERE id=$1', [id]);
      const { rows: [c] } = await query('SELECT * FROM contacts WHERE company_id=$1 AND is_primary', [id]);
      Object.assign(r, {
        email_id: e.id, company: co.name, track: co.track, to: e.to_email,
        contact: c ? { type: c.contact_type || 'company', name: c.name, role: c.role, greet_name: c.greet_name, proof: c.source_url, how: c.source_kind } : null,
        subject: e.subject, body: e.body, words: wordCount(splitSignature(e.body, sig)), proof: e.proof,
        needs_review: e.needs_review, attempts: e.checker?.attempts, rewrite_skipped: e.checker?.rewrite_skipped || null,
        rules_issues: (e.rules?.issues || []).map((i) => i.detail),
        checker_issues: (e.checker?.issues || []).map((i) => i.detail),
      });
    } catch (err) {
      r.error = err.message;
    }
    results.push(r);
  }
  const out = { results, spend_usd: Number((await spent()).toFixed(5)), max_usd: maxUsd };
  if (outDir) { fs.mkdirSync(outDir, { recursive: true }); fs.writeFileSync(path.join(outDir, 'rewrite.json'), JSON.stringify(out, null, 2)); }
  console.log(JSON.stringify(out, null, 2));
}

main().catch((e) => { console.error(e.message); process.exitCode = 1; }).finally(() => pool.end());
