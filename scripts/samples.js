// Writes sample emails from stored research briefs without storing them, creating Gmail drafts or sending anything.
//   npm run samples -- --companies 8,49 [--founder auto|<companyId>] [--pdf 49] [--out /tmp/samples] [--max-usd 0.05]
// Model calls are recorded in api_usage like any other. Before each sample the script checks that the worst case
// (two attempts, writer + checker, each capped at MAX_TOKENS output tokens) still fits under --max-usd.
import fs from 'node:fs';
import path from 'node:path';
import { pool, query } from '../src/db/pool.js';
import { writeEmail } from '../src/pipeline/writer.js';
import { findFounders, leadFounder } from '../src/pipeline/founders.js';
import { renderTailoredPdf } from '../src/resume/service.js';
import { getSettings } from '../src/lib/store.js';
import { costUsd } from '../src/lib/pricing.js';
import { normalizeDomain } from '../src/lib/domain.js';

const MAX_TOKENS = 6000;
const args = process.argv.slice(2);
const arg = (name) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : null; };

async function primaryContact(companyId) {
  const { rows: [c] } = await query('SELECT * FROM contacts WHERE company_id=$1 AND is_primary', [companyId]);
  return c || null;
}

// Looks for a named founder / CEO / CTO in what research already stored (own pages, job posts, research notes).
// No network: GitHub is not read here. Returns the founder and the contact to use (their own published address,
// or the company inbox greeting them by name).
async function founderFor(companyId) {
  const { rows: [company] } = await query('SELECT * FROM companies WHERE id=$1', [companyId]);
  const { rows: pages } = await query('SELECT url, emails, text FROM fetched_pages WHERE company_id=$1 AND status=200', [companyId]);
  const { rows: posts } = await query('SELECT url, description FROM job_posts WHERE company_id=$1', [companyId]);
  const { rows: [rb] } = await query('SELECT brief FROM research_briefs WHERE company_id=$1', [companyId]);
  const own = pages.filter((p) => normalizeDomain(p.url) === company.domain);
  const people = await findFounders({ company, pages: own, posts, researchPeople: rb?.brief?.people || [], githubOrg: null });
  const lead = leadFounder(people.filter((p) => p.email)) || leadFounder(people);
  if (!lead) return null;
  const inbox = await primaryContact(companyId);
  if (lead.email) {
    return { company, founder: lead, contact: { email: lead.email, name: lead.name, role: lead.role, contact_type: 'founder', source_url: lead.email_source_url, source_kind: lead.email_kind } };
  }
  if (!inbox) return null;
  return { company, founder: lead, contact: { ...inbox, contact_type: 'company', greet_name: lead.name } };
}

async function main() {
  const ids = String(arg('companies') || '').split(',').map(Number).filter(Number.isInteger);
  const maxUsd = Number(arg('max-usd') || 0.05);
  const outDir = arg('out') || '/tmp/samples';
  fs.mkdirSync(outDir, { recursive: true });
  const { rows: [start] } = await query('SELECT COALESCE(max(id), 0)::bigint AS id FROM api_usage');
  const spent = async () => (await query('SELECT * FROM api_usage WHERE id > $1', [start.id])).rows.reduce((s, r) => s + costUsd(r), 0);
  const settings = await getSettings();
  const worstCall = (model) => costUsd({ model, input_tokens: 12000, output_tokens: MAX_TOKENS });
  const worstSample = 2 * (worstCall(settings.models.writer) + worstCall(settings.models.checker));

  const jobs = ids.map((id) => ({ id, kind: 'primary' }));
  const founderArg = arg('founder');
  if (founderArg) {
    const candidates = founderArg === 'auto'
      ? (await query(`SELECT c.id FROM companies c JOIN research_briefs b ON b.company_id=c.id
                      WHERE c.stage NOT IN ('skipped','suppressed') AND NOT (c.id = ANY($1::bigint[])) ORDER BY c.score DESC NULLS LAST, c.id`, [ids])).rows.map((r) => Number(r.id))
      : [Number(founderArg)];
    let found = null;
    const scanned = [];
    for (const cid of candidates) {
      const f = await founderFor(cid);
      if (f) scanned.push({ company_id: cid, name: f.founder.name, role: f.founder.role, own_address: !!f.founder.email });
      if (f && (!found || (f.founder.email && !found.founder.email))) found = { cid, ...f };
      if (found?.founder.email) break;
    }
    if (found) jobs.push({ id: found.cid, kind: 'founder', contact: found.contact, founder: found.founder });
    else jobs.push({ kind: 'founder', none: true, scanned });
  }

  const results = [];
  for (const j of jobs) {
    if (j.none) { results.push({ kind: 'founder', skipped: 'No named founder / CEO / CTO in the stored research for any company.', scanned: j.scanned }); continue; }
    const before = await spent();
    if (before + worstSample > maxUsd) { results.push({ company_id: j.id, kind: j.kind, skipped: `spend cap: ${before.toFixed(4)} USD used, worst case ${worstSample.toFixed(4)}` }); continue; }
    try {
      const contact = j.contact || await primaryContact(j.id);
      const r = await writeEmail(j.id, { store: false, contact, maxTokens: MAX_TOKENS });
      const { rows: [co] } = await query('SELECT id, name, track, domain FROM companies WHERE id=$1', [j.id]);
      results.push({
        company_id: j.id, company: co.name, track: co.track, kind: j.kind, to: r.to_email, greeting: r.greeting,
        contact: { name: contact.name || null, role: contact.role || null, type: contact.contact_type || null, greet_name: contact.greet_name || null, proof: contact.source_url || null, how: contact.source_kind || null },
        founder: j.founder ? { name: j.founder.name, role: j.founder.role, source_url: j.founder.source_url, email: j.founder.email || null, email_source_url: j.founder.email_source_url || null } : null,
        subject: r.subject, body: r.body, needs_review: r.needs_review, attempts: r.attempts,
        rules_issues: r.rules.issues.map((i) => i.detail), checker_issues: (r.checker.issues || []).map((i) => i.detail),
      });
    } catch (err) {
      results.push({ company_id: j.id, kind: j.kind, error: err.message });
    }
  }

  const pdfId = Number(arg('pdf'));
  let pdf = null;
  if (Number.isInteger(pdfId) && pdfId > 0) {
    try {
      const t = await renderTailoredPdf(pdfId);
      const file = path.join(outDir, t.fileName);
      fs.writeFileSync(file, t.pdf);
      pdf = { company_id: pdfId, file: t.fileName, pages: t.pages, field: t.field, why: t.why, projects: t.projects, skills: t.skills, changes: t.changes };
    } catch (err) {
      pdf = { company_id: pdfId, error: err.message };
    }
  }
  const out = { results, pdf, spend_usd: Number((await spent()).toFixed(5)), max_usd: maxUsd };
  fs.writeFileSync(path.join(outDir, 'samples.json'), JSON.stringify(out, null, 2));
  console.log(JSON.stringify(out, null, 2));
}

main().catch((e) => { console.error(e.message); process.exitCode = 1; }).finally(() => pool.end());
