// Stage 3: find a PUBLIC hiring contact. Only addresses that are literally published on a page we can
// point to are accepted. Email patterns are never guessed. No public address -> "no_contact" + careers link.
import { query } from '../db/pool.js';
import { providers } from '../providers/index.js';
import { emailsOf } from '../lib/html.js';
import { emailDomain, normalizeDomain } from '../lib/domain.js';
import { isSuppressed, setStage, logEvent } from '../lib/store.js';
import { cleanUrl } from './research.js';

// Addresses we never write to: they are not for hiring, or nobody reads them.
const EXCLUDE = /^(no-?reply|do-?not-?reply|support|help|helpdesk|care|customercare|customer|service|sales|billing|accounts|finance|invoice|privacy|dpo|gdpr|legal|compliance|grievance|abuse|security|press|media|pr|marketing|partners?|partnerships|investors?|ir|webmaster|admin|postmaster|feedback|complaints?|nodal|escalations?)([._+-]|@)/i;

const ROLE_SCORES = [
  [/^careers?@/, 100, 'careers address'],
  [/^jobs?@/, 98, 'jobs address'],
  [/^(hiring|hire)@/, 96, 'hiring address'],
  [/^talent([._-]?(acquisition|team))?@/, 95, 'talent address'],
  [/^recruit(ing|ment|ers?)?@/, 94, 'recruiting address'],
  [/^(hr|humanresources|people|peopleops)@/, 92, 'HR address'],
  [/^(join|joinus|work|workwithus|apply)@/, 90, 'joining address'],
  [/^(hello|hi|contact|info|team|connect)@/, 40, 'general address'],
];

export function scoreEmail(email, { person = null } = {}) {
  const e = email.toLowerCase();
  if (EXCLUDE.test(e)) return { score: -1, role: 'excluded' };
  for (const [re, score, role] of ROLE_SCORES) if (re.test(e)) return { score, role };
  if (person) {
    const r = (person.role || '').toLowerCase();
    if (/recruit|talent|hr|people|hiring/.test(r)) return { score: 97, role: person.role };
    if (/founder|ceo|cto|engineering|head|vp/.test(r)) return { score: 70, role: person.role };
    return { score: 50, role: person.role };
  }
  return { score: 20, role: 'other address' };
}

function kindOf(url, fallback) {
  if (/career|jobs|join|hiring/i.test(url)) return 'careers_page';
  if (/contact/i.test(url)) return 'contact_page';
  if (/about|team/i.test(url)) return 'about_page';
  return fallback;
}

// Find the person (from research) whose first name appears in the address local part.
function personFor(email, people) {
  const local = email.split('@')[0].toLowerCase();
  return people.find((p) => {
    const first = String(p.name || '').split(/\s+/)[0].toLowerCase();
    return first.length >= 3 && local.includes(first);
  }) || null;
}

export async function findContact(companyId) {
  const { http } = await providers();
  const { rows: [company] } = await query('SELECT * FROM companies WHERE id=$1', [companyId]);
  if (!company) throw new Error(`Company ${companyId} not found`);
  if (await isSuppressed(company.domain)) {
    await setStage(companyId, 'suppressed', { reason: 'domain on suppression list' });
    return { status: 'suppressed' };
  }
  const { rows: pages } = await query('SELECT url, emails FROM fetched_pages WHERE company_id=$1 AND status=200', [companyId]);
  const { rows: posts } = await query('SELECT url, description FROM job_posts WHERE company_id=$1', [companyId]);
  const { rows: [rb] } = await query('SELECT brief, sources FROM research_briefs WHERE company_id=$1', [companyId]);
  const brief = rb?.brief || { contacts: [], people: [] };
  const people = brief.people || [];

  // Evidence: every address we saw literally written somewhere, with where we saw it.
  const evidence = new Map(); // email -> { url, kind, onOwnSite }
  const add = (email, url, kind, onOwnSite) => {
    if (!evidence.has(email)) evidence.set(email, { url, kind, onOwnSite });
  };
  for (const p of pages) for (const e of p.emails || []) add(e, p.url, kindOf(p.url, 'company_site'), true);
  for (const j of posts) for (const e of emailsOf(j.description || '')) add(e, j.url, 'job_post', normalizeDomain(j.url) === company.domain);
  for (const s of rb?.sources || []) for (const e of s.emails || []) add(e, s.url, s.kind === 'fetch' ? 'web_page' : 'search', normalizeDomain(s.url) === company.domain);

  // Contacts reported by research must be re-verified: we fetch the page ourselves and look for the literal address.
  for (const c of brief.contacts || []) {
    const email = String(c.email || '').toLowerCase().trim();
    if (!email || evidence.has(email)) continue;
    try {
      const res = await http.getPage(c.source_url);
      if (res.status === 200 && emailsOf(res.body).includes(email)) {
        add(email, cleanUrl(c.source_url), kindOf(c.source_url, 'public_post'), normalizeDomain(c.source_url) === company.domain);
      } else {
        await logEvent(companyId, 'contact_rejected', { email, source_url: c.source_url, why: 'address not found on the cited page' });
      }
    } catch (err) {
      await logEvent(companyId, 'contact_rejected', { email, source_url: c.source_url, why: err.message });
    }
  }

  const candidates = [];
  for (const [email, ev] of evidence) {
    // Their own domain, or (rarely) an outside address that is published on their own site.
    if (emailDomain(email) !== company.domain && !ev.onOwnSite) continue;
    const person = personFor(email, people);
    const { score, role } = scoreEmail(email, { person });
    if (score < 0) continue;
    candidates.push({ email, name: person?.name || null, role, score, source_url: ev.url, source_kind: ev.kind });
  }
  candidates.sort((a, b) => b.score - a.score);

  for (const c of candidates) {
    await query(
      `INSERT INTO contacts(company_id, email, name, role, source_url, source_kind, score) VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (company_id, email) DO UPDATE SET name=COALESCE(EXCLUDED.name, contacts.name), role=EXCLUDED.role,
         source_url=EXCLUDED.source_url, source_kind=EXCLUDED.source_kind, score=EXCLUDED.score`,
      [companyId, c.email, c.name, c.role, c.source_url, c.source_kind, c.score],
    );
  }
  // Only addresses that look like a route to hiring (or a general inbox) are good enough to write to.
  const best = candidates.find((c) => c.score >= 40);
  await query('UPDATE contacts SET is_primary = (email = $2) WHERE company_id=$1', [companyId, best?.email || '']);
  if (!best) {
    await setStage(companyId, 'no_contact', { careers_url: company.careers_url, candidates: candidates.length });
    return { status: 'no_contact', careersUrl: company.careers_url };
  }
  await setStage(companyId, 'contact_found', { email: best.email, source_url: best.source_url });
  return { status: 'contact_found', contact: best };
}
