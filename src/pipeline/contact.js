// Stage 3: find a PUBLIC contact. Only addresses that are literally published on a page we can point to are
// accepted. Email patterns are never guessed. Priority:
//   1. a founder / CEO / CTO's own published address (company site, public GitHub email, GitHub README, personal site)
//   2. a company inbox the company published (founders@, careers@, jobs@, hello@, team@ ...), greeting the founder by name
//   3. none: "no_contact" + the careers link
import { findFounders, isLeaderRole, leadFounder, addressOf } from './founders.js';
import { githubOrgFrom } from './research.js';
import { query } from '../db/pool.js';
import { providers } from '../providers/index.js';
import { emailsOf } from '../lib/html.js';
import { emailDomain, normalizeDomain, hostOf } from '../lib/domain.js';
import { isSuppressed, setStage, logEvent } from '../lib/store.js';
import { cleanUrl } from './research.js';

// Addresses we never write to: they are not for hiring, or nobody reads them.
const EXCLUDE = /^(no-?reply|do-?not-?reply|support|help|helpdesk|care|customercare|customer|service|sales|billing|accounts|finance|invoice|privacy|dpo|gdpr|legal|compliance|grievance|abuse|security|press|media|pr|marketing|partners?|partnerships|investors?|ir|webmaster|admin|postmaster|feedback|complaints?|nodal|escalations?)([._+-]|@)/i;

const ROLE_SCORES = [
  [/^(founders?|ceo|cto)@/, 101, 'founders address'],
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
    if (isLeaderRole(r)) return { score: 120, role: person.role };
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
  const { rows: pages } = await query('SELECT url, emails, text FROM fetched_pages WHERE company_id=$1 AND status=200', [companyId]);
  const { rows: posts } = await query('SELECT url, description FROM job_posts WHERE company_id=$1', [companyId]);
  const { rows: [rb] } = await query('SELECT brief, sources FROM research_briefs WHERE company_id=$1', [companyId]);
  const brief = rb?.brief || { contacts: [], people: [] };

  // Founders / CEO / CTO from their own pages, job posts and their GitHub org (public data only).
  const ownPages = pages.filter((p) => normalizeDomain(p.url) === company.domain || /^https:\/\/github\.com\//.test(p.url));
  const orgFromUrl = /github\.com\/([A-Za-z0-9-]+)\/?$/i.exec(company.github_url || '')?.[1] || githubOrgFrom(pages.map((p) => ({ href: p.url })));
  let founders = [];
  let foundersRead = false;
  try {
    founders = await findFounders({ company, pages: ownPages, posts, researchPeople: brief.people || [], githubOrg: orgFromUrl });
    foundersRead = true;
  } catch (err) {
    await logEvent(companyId, 'founders_error', { error: err.message });
  }
  // Derived data: people no longer found (a parser fix, a page change) are removed.
  if (foundersRead) await query('DELETE FROM company_people WHERE company_id=$1 AND NOT (lower(name) = ANY($2::text[]))', [companyId, founders.map((f) => f.name.toLowerCase())]);
  for (const f of founders) {
    await query(
      `INSERT INTO company_people(company_id, name, role, source_url, github_login, email, email_source_url) VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (company_id, lower(name)) DO UPDATE SET role=EXCLUDED.role, source_url=EXCLUDED.source_url,
         github_login=COALESCE(EXCLUDED.github_login, company_people.github_login), email=COALESCE(EXCLUDED.email, company_people.email),
         email_source_url=COALESCE(EXCLUDED.email_source_url, company_people.email_source_url)`,
      [companyId, f.name, f.role, f.source_url, f.github_login || null, f.email || null, f.email_source_url || null]);
  }
  const people = [...founders, ...(brief.people || []).filter((p) => !founders.some((f) => f.name.toLowerCase() === String(p.name || '').toLowerCase()))];
  const lead = leadFounder(founders);

  // Evidence: every address we saw literally written somewhere, with where we saw it.
  const evidence = new Map(); // email -> { url, kind, onOwnSite, verified }
  const add = (email, url, kind, onOwnSite, verified = true) => {
    const prev = evidence.get(email);
    if (!prev || (!prev.verified && verified)) evidence.set(email, { url, kind, onOwnSite, verified });
  };
  for (const p of pages) for (const e of p.emails || []) add(e, p.url, kindOf(p.url, 'company_site'), true);
  for (const j of posts) for (const e of emailsOf(j.description || '')) add(e, j.url, 'job_post', normalizeDomain(j.url) === company.domain);
  for (const s of rb?.sources || []) for (const e of s.emails || []) add(e, s.url, s.kind === 'fetch' ? 'web_page' : 'search', normalizeDomain(s.url) === company.domain);

  // Contacts reported by research: we re-read the cited page ourselves and look for the literal address.
  // - Page read and the address is on it: verified.
  // - Page read and the address is NOT on it: rejected (the model probably made it up).
  // - Page we cannot read (LinkedIn is never fetched; robots.txt, errors): accepted only when the address is
  //   on the company's own domain and the source URL really came back during research (validateBrief already
  //   dropped unseen URLs). Marked "seen in search" and ranked below anything read on the company's own site.
  for (const c of brief.contacts || []) {
    const email = String(c.email || '').toLowerCase().trim();
    if (!email || !/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/.test(email) || evidence.get(email)?.verified) continue;
    const ownDomain = emailDomain(email) === company.domain;
    const fetchable = !/(^|\.)linkedin\.com$/i.test(hostOf(c.source_url) || '');
    let found = false;
    let readable = false;
    let why = 'LinkedIn pages are not fetched';
    if (fetchable) {
      try {
        const res = await http.getPage(c.source_url);
        readable = res.status === 200 && !res.blocked;
        found = readable && emailsOf(res.body).includes(email);
        why = res.blocked ? 'page blocked by robots.txt' : readable ? 'address not found on the cited page' : `page returned ${res.status}`;
      } catch (err) {
        why = err.message;
      }
    }
    if (found) {
      add(email, cleanUrl(c.source_url), kindOf(c.source_url, 'public_post'), normalizeDomain(c.source_url) === company.domain);
    } else if (!readable && ownDomain && c.source_url) {
      add(email, cleanUrl(c.source_url), 'seen_in_search', false, false);
      await logEvent(companyId, 'contact_unverified', { email, source_url: c.source_url, why: `${why}; accepted because it is on ${company.domain} and the source came back in research` });
    } else {
      await logEvent(companyId, 'contact_rejected', { email, source_url: c.source_url, why });
    }
  }

  const candidates = [];
  // 1. Addresses founders published themselves (their GitHub, README, personal site, or the company site).
  for (const f of founders) {
    if (!f.email) continue;
    const email = f.email.toLowerCase();
    if (EXCLUDE.test(email)) continue;
    candidates.push({ email, name: f.name, role: f.role, score: 120, source_url: f.email_source_url, source_kind: f.email_kind || 'founder_site', verified: true, contact_type: 'founder', greet_name: null });
  }
  for (const [email, ev] of evidence) {
    if (candidates.some((c) => c.email === email)) continue;
    // Their own domain, or (rarely) an outside address that is published on their own site.
    if (emailDomain(email) !== company.domain && !ev.onOwnSite) continue;
    const person = personFor(email, people) || people.find((p) => addressOf(email, p.name)) || null;
    const { score, role } = scoreEmail(email, { person });
    if (score < 0) continue;
    const type = person ? (isLeaderRole(person.role) ? 'founder' : 'person') : 'company';
    candidates.push({ email, name: person?.name || null, role, score, source_url: ev.url, source_kind: ev.kind, verified: ev.verified,
      contact_type: type, greet_name: type === 'company' && lead ? lead.name : null });
  }
  // Prefer addresses we read ourselves (company site first), then ones only seen in search results.
  candidates.sort((a, b) => (b.verified - a.verified) || (b.score - a.score));

  for (const c of candidates) {
    await query(
      `INSERT INTO contacts(company_id, email, name, role, source_url, source_kind, score, contact_type, greet_name) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       ON CONFLICT (company_id, email) DO UPDATE SET name=COALESCE(EXCLUDED.name, contacts.name), role=EXCLUDED.role,
         source_url=EXCLUDED.source_url, source_kind=EXCLUDED.source_kind, score=EXCLUDED.score,
         contact_type=EXCLUDED.contact_type, greet_name=EXCLUDED.greet_name`,
      [companyId, c.email, c.name, c.role, c.source_url, c.source_kind, c.score, c.contact_type, c.greet_name],
    );
  }
  // Only addresses that look like a route to hiring (or a general inbox) are good enough to write to.
  const best = candidates.find((c) => c.contact_type === 'founder' && c.verified)
    || candidates.find((c) => c.verified && c.score >= 90) || candidates.find((c) => c.score >= 40);
  await query('UPDATE contacts SET is_primary = (email = $2) WHERE company_id=$1', [companyId, best?.email || '']);
  if (!best) {
    await setStage(companyId, 'no_contact', { careers_url: company.careers_url, candidates: candidates.length });
    return { status: 'no_contact', careersUrl: company.careers_url };
  }
  await setStage(companyId, 'contact_found', { email: best.email, source_url: best.source_url, type: best.contact_type, founders: founders.length });
  return { status: 'contact_found', contact: best };
}
