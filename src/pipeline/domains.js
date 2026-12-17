// A company's domain is the dedupe key and the root of all research, so it must be the hiring company's
// own domain, never a job board, aggregator or ATS host. Posts found through an aggregator are resolved
// here without any paid API call: the company's own website if the source gave one, a company we already
// know by name, the seed list, or a link to the company's site on the job post page itself. Anything
// still unknown waits in "domain_unverified" (no research, no email) until Kartik sets the website.
import { query, pool } from '../db/pool.js';
import { providers } from '../providers/index.js';
import { normalizeDomain, isPlatformHost } from '../lib/domain.js';
import { linksOf } from '../lib/html.js';
import { isSuppressed, logEvent } from '../lib/store.js';
import { loadSeedCompanies } from './discover.js';

const NAME_NOISE = /\b(technologies|technology|tech|labs?|ai|inc|pvt|private|ltd|limited|llp|india|software|solutions|systems|services|global|group|the|co|company|corp|corporation|hq|mobility)\b/g;

export function nameSlug(name) {
  return String(name || '').toLowerCase().replace(/&/g, ' and ').replace(NAME_NOISE, ' ').replace(/[^a-z0-9]/g, '');
}

// Does a domain plausibly belong to a company of this name? ("paytm.com" ~ "Paytm", "quickhyre.ai" ~ "Quickhyre AI")
export function domainMatchesName(domain, name) {
  const label = String(domain || '').split('.')[0].replace(/[^a-z0-9]/g, '');
  if (label.length < 3) return false;
  const slug = nameSlug(name);
  const full = String(name || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  if (label === slug || label === full) return true;
  return slug.length >= 4 && label.length >= 5 && (label.startsWith(slug) || slug.startsWith(label) || full.startsWith(label));
}

// Returns { domain, website, how } or null.
export async function resolveDomain({ name, website = null, postUrl = null }) {
  const own = normalizeDomain(website);
  if (own && !isPlatformHost(own)) return { domain: own, website: /^https?:/i.test(website) ? website : `https://${own}`, how: 'website given by the source' };

  const { rows: [known] } = await query(
    'SELECT domain, website FROM companies WHERE lower(name) = lower($1) AND domain IS NOT NULL LIMIT 1', [String(name || '').trim()]);
  if (known && !isPlatformHost(known.domain)) return { domain: known.domain, website: known.website, how: 'company already known by name' };

  try {
    const seed = loadSeedCompanies().find((s) => s.name.toLowerCase() === String(name || '').trim().toLowerCase());
    if (seed) return { domain: normalizeDomain(seed.domain), website: `https://${normalizeDomain(seed.domain)}`, how: 'seed list' };
  } catch { /* no seed file */ }

  if (postUrl) {
    try {
      const { http } = await providers();
      const res = await http.getPage(postUrl);
      if (res.status === 200 && res.body) {
        const postDomain = normalizeDomain(postUrl);
        for (const l of linksOf(res.body, postUrl)) {
          const d = normalizeDomain(l.href);
          if (!d || d === postDomain || isPlatformHost(d)) continue;
          if (domainMatchesName(d, name)) return { domain: d, website: `https://${d}`, how: `link on the job post (${postUrl})` };
        }
      }
    } catch { /* unreadable post page: stays unverified */ }
  }
  return null;
}

// Stores a company whose domain is not known yet. Dedupes on the name.
export async function upsertUnverifiedCompany({ name, source }) {
  const { rows: [row] } = await query(
    `INSERT INTO companies(name, domain, website, source, stage) VALUES ($1, NULL, NULL, $2, 'domain_unverified')
     ON CONFLICT (lower(name)) WHERE domain IS NULL DO UPDATE SET updated_at = now()
     RETURNING id, stage, (xmax = 0) AS created`,
    [String(name).trim().slice(0, 120), source],
  );
  if (row.created) await logEvent(row.id, 'discovered', { source, domain: 'unverified' });
  return row;
}

// Removes anything that was produced from a wrong domain (pages, brief, contacts, unsent emails).
async function clearDerived(client, id) {
  await client.query('DELETE FROM fetched_pages WHERE company_id=$1', [id]);
  await client.query('DELETE FROM research_briefs WHERE company_id=$1', [id]);
  await client.query('DELETE FROM contacts WHERE company_id=$1', [id]);
  await client.query("DELETE FROM emails WHERE company_id=$1 AND status='ready'", [id]);
}

// Points a company at its real domain. Merges into an existing company with that domain if there is one.
export async function setCompanyDomain(id, { domain, website, how }) {
  const d = normalizeDomain(domain || website);
  if (!d || isPlatformHost(d)) throw Object.assign(new Error('Give the company\'s own website, not a job board or ATS link'), { status: 400 });
  if (await isSuppressed(d)) throw Object.assign(new Error(`${d} is on the suppression list`), { status: 400 });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: [other] } = await client.query('SELECT id FROM companies WHERE domain=$1 AND id<>$2', [d, id]);
    let result;
    if (other) {
      await client.query('UPDATE job_posts SET company_id=$1 WHERE company_id=$2', [other.id, id]);
      await client.query('DELETE FROM companies WHERE id=$1', [id]);
      result = { id: other.id, merged: true, domain: d };
    } else {
      await clearDerived(client, id);
      await client.query(
        `UPDATE companies SET domain=$2, website=$3, stage='found', attempts=0, last_error=NULL, careers_url=NULL,
           linkedin_url=NULL, github_url=NULL, updated_at=now() WHERE id=$1`,
        [id, d, website && /^https?:/i.test(website) ? website : `https://${d}`],
      );
      result = { id, merged: false, domain: d };
    }
    await client.query('COMMIT');
    await logEvent(result.id, 'domain_set', { domain: d, how, from_company: id });
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

// Fixes companies stored with an aggregator/ATS domain, and retries unresolved ones. No paid API calls.
// Companies already drafted, sent or further along are left alone.
export async function repairDomains() {
  const { rows } = await query(
    `SELECT c.id, c.name, c.domain, c.stage, (SELECT url FROM job_posts j WHERE j.company_id=c.id ORDER BY j.created_at LIMIT 1) AS post_url
     FROM companies c WHERE c.stage IN ('found','domain_unverified','researched','contact_found','no_contact','email_ready')`);
  const report = { fixed: [], unverified: [], merged: [] };
  for (const c of rows) {
    const bad = c.domain && isPlatformHost(c.domain);
    if (!bad && c.stage !== 'domain_unverified') continue;
    const r = await resolveDomain({ name: c.name, postUrl: c.post_url });
    if (r && !(await isSuppressed(r.domain))) {
      const out = await setCompanyDomain(c.id, r);
      (out.merged ? report.merged : report.fixed).push({ id: c.id, name: c.name, from: c.domain, to: r.domain, how: r.how });
      continue;
    }
    if (c.stage === 'domain_unverified') { report.unverified.push({ id: c.id, name: c.name }); continue; }
    // Wrong domain and no way to resolve it for free: park the company.
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const { rows: [twin] } = await client.query('SELECT id FROM companies WHERE domain IS NULL AND lower(name)=lower($1) AND id<>$2', [c.name, c.id]);
      if (twin) {
        await client.query('UPDATE job_posts SET company_id=$1 WHERE company_id=$2', [twin.id, c.id]);
        await client.query('DELETE FROM companies WHERE id=$1', [c.id]);
      } else {
        await clearDerived(client, c.id);
        await client.query(
          `UPDATE companies SET domain=NULL, website=NULL, careers_url=NULL, linkedin_url=NULL, github_url=NULL,
             stage='domain_unverified', attempts=0, last_error=NULL, updated_at=now() WHERE id=$1`, [c.id]);
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
    await logEvent(c.id, 'stage', { stage: 'domain_unverified', why: `${c.domain} is a job board / aggregator, not ${c.name}'s own domain` });
    report.unverified.push({ id: c.id, name: c.name, from: c.domain });
  }
  return report;
}


// Track B: a startup named in a funding headline. Tries the normal resolver (known company, seed list, a link
// in the article), then checks a few obvious domains for the name (plutas.ai, unmannd.com ...). A probed
// domain is accepted only when its own page title / site name contains the startup's name. Never guesses emails.
export async function resolveFundedDomain({ name, articleUrl = null }) {
  const viaArticle = articleUrl && !/news\.google\.com/i.test(articleUrl) ? articleUrl : null;
  const r = await resolveDomain({ name, postUrl: viaArticle });
  if (r) return r;
  const raw = String(name || '').trim().toLowerCase();
  const slug = raw.replace(/[^a-z0-9]/g, '');
  const short = nameSlug(name);
  if (slug.length < 3) return null;
  const candidates = /^[a-z0-9-]+\.[a-z]{2,}$/.test(raw) ? [raw] : [];
  for (const s of [...new Set([slug, short].filter((x) => x && x.length >= 3))]) {
    for (const tld of ['com', 'ai', 'in', 'io', 'co']) candidates.push(`${s}.${tld}`);
  }
  const { http } = await providers();
  const trimmed = slug.replace(/(ai|tech|labs?)$/, '');
  const want = trimmed.length >= 4 ? trimmed : slug;
  for (const d of [...new Set(candidates)].slice(0, 7)) {
    if (isPlatformHost(d)) continue;
    try {
      const res = await http.getPage(`https://${d}`);
      if (res.status !== 200 || !res.body) continue;
      if (normalizeDomain(res.url || d) !== normalizeDomain(d)) continue; // parked or redirected elsewhere
      const title = `${(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(res.body) || [])[1] || ''} ${(/property=["']og:site_name["'][^>]*content=["']([^"']+)/i.exec(res.body) || [])[1] || ''}`;
      if (title.toLowerCase().replace(/[^a-z0-9]/g, '').includes(want)) return { domain: normalizeDomain(d), website: `https://${normalizeDomain(d)}`, how: `site title matches the name (${d})` };
    } catch { /* unreachable: try the next */ }
  }
  return null;
}
