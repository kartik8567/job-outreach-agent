// Stage 1: discover companies hiring freshers for backend / full-stack / SWE roles.
// Sources: public ATS boards for a seed list, HN "Who is hiring" (remote India), and Claude web search.
// Idempotent: companies dedupe on domain, job posts on URL.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { query } from '../db/pool.js';
import { config } from '../config.js';
import { providers } from '../providers/index.js';
import { webSearchTool } from '../providers/llm/tools.js';
import { normalizeDomain, isPlatformHost } from '../lib/domain.js';
import { getSettings, isSuppressed, logEvent, recordUsage, usedTools, withLock } from '../lib/store.js';
import { resolveDomain, upsertUnverifiedCompany, repairDomains } from './domains.js';
import { log } from '../lib/log.js';
import { fetchBoard } from '../sources/ats.js';
import { fetchHnPosts } from '../sources/hn.js';
import { matchJob } from './match.js';
import { DISCOVER_SEARCH_SYSTEM, DISCOVER_STRUCTURE_SYSTEM, DISCOVER_SCHEMA } from './prompts.js';

const here = path.dirname(fileURLToPath(import.meta.url));

export function loadSeedCompanies() {
  const file = process.env.SEED_COMPANIES_FILE
    || path.resolve(here, config.mockMode ? '../../fixtures/seed-companies.mock.json' : '../../config/seed-companies.json');
  return JSON.parse(fs.readFileSync(file, 'utf8')).companies;
}

export async function upsertCompany({ name, domain, website, source, careersUrl = null }) {
  const d = normalizeDomain(domain || website);
  if (!d) throw new Error(`Cannot work out a domain for ${name}`);
  if (isPlatformHost(d)) throw new Error(`${d} is a job platform, not a company domain`);
  const { rows } = await query(
    `INSERT INTO companies(name, domain, website, source, careers_url) VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT (domain) DO UPDATE SET website = COALESCE(companies.website, EXCLUDED.website),
       careers_url = COALESCE(companies.careers_url, EXCLUDED.careers_url)
     RETURNING id, stage, (xmax = 0) AS created`,
    [name.trim().slice(0, 120), d, website || `https://${d}`, source, careersUrl],
  );
  const row = rows[0];
  if (row.created) await logEvent(row.id, 'discovered', { source });
  return row;
}

export async function upsertJobPost(companyId, p) {
  const { rows } = await query(
    `INSERT INTO job_posts(company_id, url, title, location, source, match_reason, description, posted_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
     ON CONFLICT (url) DO NOTHING RETURNING id`,
    [companyId, p.url, p.title.slice(0, 200), (p.location || '').slice(0, 200), p.source, p.reason || null,
      (p.description || '').slice(0, 20000), p.postedAt ? new Date(p.postedAt) : null],
  );
  return rows[0]?.id || null;
}

async function save(post, stats) {
  if (!post.company || !post.url) { stats.skipped++; return; }
  const r = await resolveDomain({ name: post.company, website: post.domain || post.website, postUrl: post.url });
  let c;
  if (!r) {
    // Found through an aggregator and the company's own site is unknown: park it, never research the board.
    c = await upsertUnverifiedCompany({ name: post.company, source: post.source });
    stats.domainUnverified++;
  } else {
    if (await isSuppressed(r.domain)) { stats.suppressed++; return; }
    c = await upsertCompany({ name: post.company, domain: r.domain, website: r.website, source: post.source, careersUrl: post.careersUrl });
  }
  if (c.created) stats.newCompanies++;
  if (await upsertJobPost(c.id, post)) stats.newPosts++;
}

async function fromAts(http, settings, stats) {
  for (const seed of loadSeedCompanies()) {
    try {
      const posts = await fetchBoard(http, seed);
      for (const p of posts) {
        const m = matchJob(p, settings);
        if (!m.ok) continue;
        await save({ ...p, company: seed.name, domain: seed.domain, website: `https://${seed.domain}`, source: `ats:${seed.ats}`, reason: m.reason }, stats);
      }
    } catch (err) {
      stats.errors.push(`${seed.name}: ${err.message}`);
    }
  }
}

async function fromHn(http, settings, stats) {
  try {
    for (const p of await fetchHnPosts(http)) {
      const m = matchJob(p, settings);
      if (!m.ok || !p.website) continue;
      await save({ ...p, source: 'hn', reason: `${m.reason}; HN Who is hiring` }, stats);
    }
  } catch (err) {
    stats.errors.push(`HN: ${err.message}`);
  }
}

async function fromWebSearch(llm, settings, stats) {
  const model = settings.models.discover;
  // Daily search budget for discovery, counted from recorded usage so retries and repeat runs cannot exceed it.
  const cap = Number(process.env.DISCOVER_MAX_SEARCHES || process.env.MAX_DISCOVERY_SEARCHES || 3);
  const used = await usedTools({ stage: 'discover', sinceToday: true, tz: config.tz });
  const left = Math.max(0, cap - used.searches);
  if (left === 0) { stats.webSearch = `skipped: ${used.searches}/${cap} discovery searches already used today`; return; }
  const prompt = `Target roles: ${settings.targetRoles.join(', ')}.\nTarget locations: ${settings.locations.join(', ')}.\nToday is ${new Date().toISOString().slice(0, 10)}. Find up to 10 matching open posts.`;
  try {
    const search = await llm.run('discover_search', {
      model, system: DISCOVER_SEARCH_SYSTEM, prompt, effort: 'low',
      tools: [webSearchTool(left)], maxTokens: 3000, allowTruncated: true,
      input: { roles: settings.targetRoles, locations: settings.locations },
    });
    await recordUsage({ stage: 'discover', model, ...search.usage });
    const seen = new Set(search.sources.map((s) => s.url.replace(/\/$/, '')));
    const structured = await llm.run('discover_structure', {
      model, system: DISCOVER_STRUCTURE_SYSTEM, prompt: `Notes:\n${search.text}`, schema: DISCOVER_SCHEMA, effort: 'low', thinking: false, maxTokens: 4000,
      input: { notes: search.text },
    });
    await recordUsage({ stage: 'discover', model, ...structured.usage });
    for (const j of structured.json?.jobs || []) {
      // Only keep posts whose URL really came back from search (no invented links).
      if (!seen.has(String(j.url).replace(/\/$/, ''))) { stats.unverified++; continue; }
      const m = matchJob({ title: j.title, location: j.location, description: j.why }, settings);
      if (!m.ok) continue;
      const website = j.website || (!isPlatformHost(j.url) ? new URL(j.url).origin : null);
      await save({ company: j.company, website, title: j.title, location: j.location, url: j.url, source: 'web_search', reason: `${m.reason}; ${j.why}`, description: j.why }, stats);
    }
  } catch (err) {
    stats.errors.push(`web search: ${err.message}`);
  }
}

export async function discover({ sources = ['ats', 'hn', 'web'] } = {}) {
  // One discovery at a time across the worker, the CLI and the dashboard.
  return withLock('discover', async () => {
    const { llm, http } = await providers();
    const settings = await getSettings();
    const stats = { newCompanies: 0, newPosts: 0, skipped: 0, suppressed: 0, unverified: 0, domainUnverified: 0, errors: [] };
    stats.repaired = await repairDomains();
    if (sources.includes('ats')) await fromAts(http, settings, stats);
    if (sources.includes('hn')) await fromHn(http, settings, stats);
    if (sources.includes('web')) await fromWebSearch(llm, settings, stats);
    log.info('discover done', stats);
    return stats;
  }, { ttlSeconds: 1800, onBusy: () => ({ skipped: 'another discovery run is in progress' }) });
}

// Manual add from the dashboard.
export async function addCompanyManually({ name, website, jobUrl, jobTitle, location }) {
  if (!name || !website) throw new Error('Name and website are required');
  const domain = normalizeDomain(website);
  if (!domain || isPlatformHost(domain)) throw new Error('Give the company\'s own website, not a job board link');
  if (await isSuppressed(domain)) throw new Error(`${domain} is on the suppression list`);
  const c = await upsertCompany({ name, domain, website: /^https?:/.test(website) ? website : `https://${website}`, source: 'manual' });
  if (jobUrl) {
    await upsertJobPost(c.id, { url: jobUrl, title: jobTitle || 'Software Engineer', location: location || '', source: 'manual', reason: 'Added by Kartik' });
  }
  return c;
}
