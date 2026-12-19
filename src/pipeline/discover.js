// Stage 1: discover companies. Two tracks, both free by default (no LLM, no search):
//   job:    newest matching posts from public job-board JSON (Greenhouse, Lever, Ashby, SmartRecruiters,
//           Workable, Recruitee) over a verified seed list, HN "Who is hiring" (Algolia API), and the
//           Remotive / Remote OK APIs (remote roles open to India), and Adzuna / Jooble when their keys are set.
//           Posts older than 30 days are dropped.
//   funded: startups that announced a funding round in the last 60 days, from public RSS feeds (Inc42,
//           YourStory, TechCrunch, Google News searches), parsed in code.
// Claude web search is used only in deep mode (and once on a thin day in lean mode); never in free mode.
// Idempotent: companies dedupe on domain, job posts on URL.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { query } from '../db/pool.js';
import { config, modeCaps } from '../config.js';
import { providers } from '../providers/index.js';
import { webSearchTool } from '../providers/llm/tools.js';
import { normalizeDomain, isPlatformHost } from '../lib/domain.js';
import { htmlToText } from '../lib/html.js';
import { getSettings, isSuppressed, logEvent, recordUsage, setStage, usedTools, withLock } from '../lib/store.js';
import { resolveDomain, upsertUnverifiedCompany, repairDomains } from './domains.js';
import { contactedCompanyFor, noteLeadAfterContact, findContacted } from './contacted.js';
import { resolveFundedDomain, autoResolveWebsites } from './website.js';
import { log } from '../lib/log.js';
import { fetchBoard } from '../sources/ats.js';
import { fetchHnPosts } from '../sources/hn.js';
import { fetchRemotePosts } from '../sources/remote.js';
import { sourceKeys, sourceNotes, fetchAdzuna, fetchJooble, dedupePosts } from '../sources/jobapis.js';
import { fetchFundingNews, parseFundingHeadlines, rejectReason } from '../sources/funding.js';
import { ALERT_PLATFORMS, gmailQuery, platformOf, parseAlertHtml } from '../sources/alerts.js';
import { matchJob, isFresh, MAX_POST_AGE_DAYS } from './match.js';
import { DISCOVER_SEARCH_SYSTEM, DISCOVER_STRUCTURE_SYSTEM, DISCOVER_SCHEMA, ALERT_EXTRACT_SYSTEM, ALERT_SCHEMA } from './prompts.js';
import { isJunkCompanyName } from '../lib/names.js';

const here = path.dirname(fileURLToPath(import.meta.url));
// The offline demo's fixtures are dated around this day; freshness is judged against it in mock mode.
export const MOCK_NOW = '2026-12-17T12:00:00Z';
export const FUNDING_MAX_AGE_DAYS = 60;

export function loadSeedCompanies() {
  const file = process.env.SEED_COMPANIES_FILE
    || path.resolve(here, config.mockMode ? '../../fixtures/seed-companies.mock.json' : '../../data/seed-companies.json');
  return JSON.parse(fs.readFileSync(file, 'utf8')).companies;
}

export async function upsertCompany({ name, domain, website, source, careersUrl = null, track = 'job', funding = null }) {
  if (isJunkCompanyName(name)) throw new Error(`"${name}" is not a company name`);
  const d = normalizeDomain(domain || website);
  if (!d) throw new Error(`Cannot work out a domain for ${name}`);
  if (isPlatformHost(d)) throw new Error(`${d} is a job platform, not a company domain`);
  // A company already emailed (same name, domain or recipient domain under another row): the lead is kept on that
  // company as history, never a new company that could be emailed a second time.
  const { rowCount: known } = await query('SELECT 1 FROM companies WHERE domain=$1', [d]);
  if (!known) {
    const twin = await contactedCompanyFor({ name, domain: d });
    if (twin) {
      if (track === 'funded') await noteLeadAfterContact(twin.id, twin.dup, { source, name, url: funding?.url || null });
      return { id: twin.id, stage: twin.stage, created: false, contacted: twin.dup };
    }
  }
  const { rows } = await query(
    `INSERT INTO companies(name, domain, website, source, careers_url, track, funding) VALUES ($1,$2,$3,$4,$5,$6,$7)
     ON CONFLICT (domain) DO UPDATE SET website = COALESCE(companies.website, EXCLUDED.website),
       careers_url = COALESCE(companies.careers_url, EXCLUDED.careers_url),
       funding = COALESCE(EXCLUDED.funding, companies.funding)
     RETURNING id, stage, (xmax = 0) AS created`,
    [name.trim().slice(0, 120), d, website || `https://${d}`, source, careersUrl, track, funding ? JSON.stringify(funding) : null],
  );
  const row = rows[0];
  if (row.created) await logEvent(row.id, 'discovered', { source, track });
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
  if (!post.company || !post.url || isJunkCompanyName(post.company)) { stats.skipped++; return; }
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
  if (await upsertJobPost(c.id, post)) {
    stats.newPosts++;
    await noteIfContacted(c, post, stats);
  }
}

// A new job post for a company already emailed: kept as history on that company ("New job post: X, already emailed").
async function noteIfContacted(c, post, stats) {
  const dup = c.contacted || (['sent', 'replied', 'interview', 'rejected'].includes(c.stage) ? await findContacted({ companyId: c.id }) : null);
  if (!dup) return;
  await noteLeadAfterContact(c.id, dup, { source: post.source, title: post.title, url: post.url, name: post.company });
  stats.afterContact = (stats.afterContact || 0) + 1;
}

// Role, place and seniority (matchJob), then freshness. Contract / internship type goes into the reason so the
// ranking can push it down.
function keep(p, settings, stats, now) {
  const m = matchJob(p, settings);
  if (!m.ok) return null;
  if (!isFresh(p.postedAt, { now })) { stats.stale++; return null; }
  const type = p.employmentType && /contract|intern|temp|freelance|part/i.test(p.employmentType) ? `; type: ${p.employmentType}` : '';
  return { ...m, reason: `${m.reason}${type}` };
}

async function fromAts(http, settings, stats, now) {
  for (const seed of loadSeedCompanies()) {
    try {
      const posts = await fetchBoard(http, seed);
      for (const p of posts) {
        const m = keep(p, settings, stats, now);
        if (!m) continue;
        await save({ ...p, company: seed.name, domain: seed.domain, website: `https://${seed.domain}`, source: `ats:${seed.ats}`, reason: m.reason }, stats);
      }
    } catch (err) {
      stats.errors.push(`${seed.name}: ${err.message}`);
    }
  }
}

async function fromHn(http, settings, stats, now) {
  try {
    for (const p of await fetchHnPosts(http)) {
      const m = keep(p, settings, stats, now);
      if (!m || !p.website) continue;
      await save({ ...p, source: 'hn', reason: `${m.reason}; HN Who is hiring` }, stats);
    }
  } catch (err) {
    stats.errors.push(`HN: ${err.message}`);
  }
}

async function fromRemoteBoards(http, settings, stats, now) {
  const { posts, errors } = await fetchRemotePosts(http);
  stats.errors.push(...errors);
  for (const p of posts) {
    const m = keep(p, settings, stats, now);
    if (!m) continue;
    try { await save({ ...p, reason: `${m.reason}; via ${p.source === 'remotive' ? 'Remotive' : 'Remote OK'}` }, stats); } catch (err) { stats.errors.push(`${p.company}: ${err.message}`); }
  }
}

// Adzuna and Jooble (optional keys): one pass a day each, the same filters as every other source, and the same
// job listed twice (by both, or already saved) kept once. The company is parked until its own site is confirmed.
async function fromJobApis(http, settings, stats, now) {
  const keys = sourceKeys();
  const notes = sourceNotes();
  stats.apis = {};
  const posts = [];
  for (const [name, fetcher] of [['adzuna', fetchAdzuna], ['jooble', fetchJooble]]) {
    if (!keys[name]) { stats.apis[name] = notes[name].note; continue; }
    const { rows: [done] } = await query(
      `SELECT 1 AS x FROM events WHERE company_id IS NULL AND kind='source_pass' AND detail->>'source' = $1
         AND (created_at AT TIME ZONE $2)::date = (now() AT TIME ZONE $2)::date LIMIT 1`, [name, config.tz]);
    if (done) { stats.apis[name] = 'already ran today'; continue; }
    const out = await fetcher(http, keys[name]);
    stats.errors.push(...out.errors);
    await logEvent(null, 'source_pass', { source: name, posts: out.posts.length, errors: out.errors.length });
    stats.apis[name] = `${out.posts.length} posts`;
    posts.push(...out.posts);
  }
  const unique = dedupePosts(posts);
  stats.apiDuplicates = posts.length - unique.length;
  for (const p of unique) {
    const m = keep(p, settings, stats, now);
    if (!m) continue;
    try {
      const { rowCount: skippedBefore } = await query(`SELECT 1 FROM companies WHERE lower(name)=lower($1) AND stage IN ('skipped','suppressed')`, [p.company]);
      if (skippedBefore) { stats.skippedBefore = (stats.skippedBefore || 0) + 1; continue; }
      const { rowCount: dup } = await query(
        `SELECT 1 FROM job_posts j JOIN companies c ON c.id = j.company_id WHERE lower(c.name)=lower($1) AND lower(j.title)=lower($2)`, [p.company, p.title]);
      if (dup) { stats.apiDuplicates++; continue; }
      await save({ ...p, reason: `${m.reason}; via ${p.source === 'adzuna' ? 'Adzuna' : 'Jooble'}` }, stats);
    } catch (err) { stats.errors.push(`${p.company}: ${err.message}`); }
  }
}

// Track B: recently funded startups. No job post is needed; the article is the source of the funding fact.
async function fromFunding(http, stats, now) {
  const { items, errors } = await fetchFundingNews(http, { now, maxAgeDays: FUNDING_MAX_AGE_DAYS });
  stats.errors.push(...errors);
  stats.fundingSeen = items.length;
  for (const it of items) {
    const funding = { round: it.round, amount: it.amount, date: it.date, investors: it.investors, url: it.url, title: it.title, source: it.source, publisher: it.publisher };
    try {
      // A name that was skipped before (by Kartik or by the name cleanup) is never added again.
      const { rowCount: skippedBefore } = await query(`SELECT 1 FROM companies WHERE lower(name)=lower($1) AND stage IN ('skipped','suppressed')`, [it.company]);
      if (skippedBefore) { stats.skippedBefore = (stats.skippedBefore || 0) + 1; continue; }
      const r = await resolveFundedDomain({ name: it.company, articleUrl: it.url, headline: it.title });
      if (!r) {
        const c = await upsertUnverifiedCompany({ name: it.company, source: `funding:${it.source}` });
        await query(`UPDATE companies SET track='funded', funding=COALESCE(funding, $2) WHERE id=$1 AND stage='domain_unverified'`, [c.id, JSON.stringify(funding)]);
        if (c.created) { stats.newCompanies++; stats.newFunded++; }
        stats.domainUnverified++;
        continue;
      }
      if (await isSuppressed(r.domain)) { stats.suppressed++; continue; }
      const c = await upsertCompany({ name: it.company, domain: r.domain, website: r.website, source: `funding:${it.source}`, track: 'funded', funding });
      if (c.created) { stats.newCompanies++; stats.newFunded++; }
    } catch (err) {
      stats.errors.push(`${it.company}: ${err.message}`);
    }
  }
}

// Re-reads the stored headline of every funded company with the current parser. Free, no API calls.
//  - the headline gives no usable startup (rumour, big company, generic phrase, non-tech business): skipped;
//  - it gives a cleaner name ("Y Combinator-backed Firstwork" -> "Firstwork"): renamed, or skipped as a duplicate
//    when a company with that name already exists;
//  - it is a roundup of several startups mashed into one name: skipped (each startup is its own company).
// Companies that already have an email are never changed, only reported. Skips go through the normal skip stage
// with the reason in the activity log, and discovery never re-adds a skipped name.
export async function cleanFundedNames({ dryRun = false } = {}) {
  const { rows } = await query(
    `SELECT c.id, c.name, c.stage, c.domain, c.funding->>'title' AS title,
       (SELECT count(*)::int FROM emails e WHERE e.company_id=c.id) AS emails
     FROM companies c WHERE c.track='funded' AND c.stage NOT IN ('skipped','suppressed') AND c.funding->>'title' IS NOT NULL ORDER BY c.id`);
  const report = { renamed: [], skipped: [], keptWithEmail: [] };
  for (const c of rows) {
    const names = parseFundingHeadlines(c.title).map((x) => x.company);
    if (names.includes(c.name)) continue;
    let action;
    if (!names.length) action = { skip: rejectReason(c.title) };
    else if (names.length > 1) action = { skip: `a roundup headline naming ${names.join(', ')}; each is its own company` };
    else {
      const { rows: [twin] } = await query('SELECT id, name FROM companies WHERE lower(name)=lower($1) AND id<>$2 ORDER BY id LIMIT 1', [names[0], c.id]);
      action = twin ? { skip: `duplicate of company #${twin.id} (${twin.name})` } : { rename: names[0] };
    }
    const entry = { id: c.id, name: c.name, stage: c.stage, ...action };
    if (c.emails > 0) { report.keptWithEmail.push(entry); continue; }
    if (action.rename) {
      report.renamed.push(entry);
      if (!dryRun) {
        await query('UPDATE companies SET name=$2, updated_at=now() WHERE id=$1', [c.id, action.rename]);
        await logEvent(c.id, 'renamed', { from: c.name, to: action.rename, why: 'name cleaned from the funding headline', by: 'name cleanup' });
      }
    } else {
      report.skipped.push(entry);
      if (!dryRun) await setStage(c.id, 'skipped', { by: 'name cleanup', reason: action.skip, from: c.stage });
    }
  }
  return report;
}

// Companies whose name is job-alert boilerplate or a headline fragment ("Edit alert", "1 connection", "To"): skipped
// with the reason, never deleted. Companies with any email are left alone.
export async function cleanJunkNames({ dryRun = false } = {}) {
  const { rows } = await query(
    `SELECT c.id, c.name, c.stage, (SELECT count(*)::int FROM emails e WHERE e.company_id=c.id) AS emails
     FROM companies c WHERE c.stage <> 'suppressed'
       AND NOT EXISTS (SELECT 1 FROM events e WHERE e.company_id=c.id AND e.kind='stage' AND e.detail->>'by'='name cleanup')
     ORDER BY c.id`);
  const out = { skipped: [], keptWithEmail: [] };
  for (const c of rows) {
    if (!isJunkCompanyName(c.name)) continue;
    const entry = { id: c.id, name: c.name, stage: c.stage };
    if (c.emails > 0) { out.keptWithEmail.push(entry); continue; }
    out.skipped.push(entry);
    if (!dryRun) await setStage(c.id, 'skipped', { by: 'name cleanup', reason: `"${c.name}" is not a company name (job-alert or headline text)`, from: c.stage });
  }
  return out;
}

// Job-alert emails in Kartik's Gmail (read-only). Links in them are tracking links: stored as the Apply link,
// never fetched. The company's own domain is resolved from its name (known company, seed list, its own site).
async function saveAlertJob(post, stats) {
  if (!post.company || isJunkCompanyName(post.company)) { stats.skipped++; return; }
  const r = await resolveFundedDomain({ name: post.company });
  let c;
  if (!r) {
    c = await upsertUnverifiedCompany({ name: post.company, source: post.source });
    stats.domainUnverified++;
  } else {
    if (await isSuppressed(r.domain)) { stats.suppressed++; return; }
    c = await upsertCompany({ name: post.company, domain: r.domain, website: r.website, source: post.source });
  }
  if (c.created) stats.newCompanies++;
  if (await upsertJobPost(c.id, post)) { stats.newPosts++; stats.alertJobs++; await noteIfContacted(c, post, stats); }
}

export async function fromAlerts({ gmail, llm, settings, stats, now }) {
  const status = await gmail.status().catch(() => ({ connected: false }));
  if (!status.connected || !gmail.searchMessages) { stats.alerts = 'Connect Gmail to read job alerts'; return; }
  const platforms = (settings.alertPlatforms || []).filter((k) => ALERT_PLATFORMS[k]);
  if (!platforms.length) { stats.alerts = 'no alert platforms enabled'; return; }
  let ids;
  try { ids = await gmail.searchMessages(gmailQuery(platforms), 50); } catch (err) { stats.errors.push(`job alerts: ${err.message}`); return; }
  const { rows } = await query('SELECT message_id FROM alert_messages WHERE message_id = ANY($1::text[])', [ids]);
  const done = new Set(rows.map((r) => r.message_id));
  let llmLeft = config.limits.alertLlmFallbacksPerRun;
  for (const id of ids.filter((x) => !done.has(x))) {
    const msg = await gmail.getMessage(id);
    if (!msg) continue;
    const platform = platformOf(msg.from);
    if (!platform || !platforms.includes(platform)) {
      await query(`INSERT INTO alert_messages(message_id, platform, jobs, method) VALUES ($1,$2,0,'skipped') ON CONFLICT DO NOTHING`, [id, platform]);
      continue;
    }
    let jobs = parseAlertHtml(msg.html || msg.text, { platform, received: msg.date });
    let method = jobs.length ? 'code' : 'none';
    const hasLinks = ALERT_PLATFORMS[platform].job.test(msg.html || msg.text || '');
    if (!jobs.length && hasLinks && llmLeft > 0) {
      // One batched Haiku call for the whole email, only when the code parser found nothing.
      llmLeft--;
      const model = settings.models.discover;
      const text = `${htmlToText(msg.html || '')}\n${msg.text || ''}`.slice(0, 12000);
      const links = [...String(msg.html || '').matchAll(/href=["']([^"']+)["']/gi)].map((m) => m[1]).filter((u) => ALERT_PLATFORMS[platform].job.test(u)).slice(0, 40);
      try {
        const out = await llm.run('alert_extract', {
          model, system: ALERT_EXTRACT_SYSTEM, schema: ALERT_SCHEMA, effort: 'low', thinking: false, maxTokens: 2000,
          prompt: `Portal: ${ALERT_PLATFORMS[platform].label}\nJob links in the email:\n${links.join('\n')}\n\nEmail text:\n${text}`,
          input: { platform, text, links },
        });
        await recordUsage({ stage: 'alerts', model, ...out.usage });
        const allowed = new Set(links);
        jobs = (out.json?.jobs || []).filter((j) => allowed.has(j.url)).map((j) => ({ title: j.title, company: j.company, location: j.location || '', url: j.url, postedAt: null, description: j.posted ? `posted ${j.posted}` : '', source: `alert:${platform}` }));
        method = 'llm';
      } catch (err) { stats.errors.push(`job alert ${platform}: ${err.message}`); }
    }
    let kept = 0;
    for (const j of jobs) {
      const m = keep(j, settings, stats, now);
      if (!m) continue;
      try { await saveAlertJob({ ...j, reason: `${m.reason}; from a ${ALERT_PLATFORMS[platform].label} job alert` }, stats); kept++; } catch (err) { stats.errors.push(`${j.company}: ${err.message}`); }
    }
    await query('INSERT INTO alert_messages(message_id, platform, jobs, method) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING', [id, platform, jobs.length, method]);
    stats.alertEmails = (stats.alertEmails || 0) + 1;
    stats.alertParse = { ...(stats.alertParse || {}), [platform]: method };
  }
}

async function companiesFoundToday() {
  const { rows: [r] } = await query(
    `SELECT count(*)::int AS n FROM companies WHERE domain IS NOT NULL
       AND (created_at AT TIME ZONE $1)::date = (now() AT TIME ZONE $1)::date`, [config.tz]);
  return r.n;
}

async function fromWebSearch(llm, settings, stats, mode) {
  const model = settings.models.discover;
  // Daily search budget for discovery, from the research mode, counted from recorded usage so retries and
  // repeat runs cannot exceed it. Free mode never searches.
  const cap = modeCaps(mode).discoverSearchesPerDay;
  if (cap === 0) { stats.webSearch = `skipped: ${mode} mode makes no web searches`; return; }
  if (mode === 'lean') {
    const found = await companiesFoundToday();
    if (found >= config.limits.leanDiscoverMinNew) { stats.webSearch = `skipped: lean mode, ${found} new companies today from the free sources`; return; }
  }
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

export const ALL_SOURCES = ['ats', 'hn', 'remote', 'apis', 'alerts', 'funded', 'web'];

export async function discover({ sources = ALL_SOURCES, mode: forcedMode = null, now = null } = {}) {
  // One discovery at a time across the worker, the CLI and the dashboard.
  return withLock('discover', async () => {
    const { llm, http, gmail } = await providers();
    const settings = await getSettings();
    const mode = forcedMode || settings.researchMode || 'free';
    const at = now || (config.mockMode ? new Date(MOCK_NOW) : new Date());
    const stats = { mode, newCompanies: 0, newFunded: 0, newPosts: 0, skipped: 0, suppressed: 0, unverified: 0, domainUnverified: 0, stale: 0, alertJobs: 0, errors: [] };
    stats.repaired = await repairDomains();
    // Companies left without a website by earlier runs: article link, job board, likely domains, maybe 1 search.
    try { stats.websites = await autoResolveWebsites({ limit: 30 }); } catch (err) { stats.errors.push(`website finding: ${err.message}`); }
    if (sources.includes('ats')) await fromAts(http, settings, stats, at);
    if (sources.includes('hn')) await fromHn(http, settings, stats, at);
    if (sources.includes('remote')) await fromRemoteBoards(http, settings, stats, at);
    if (sources.includes('apis')) await fromJobApis(http, settings, stats, at);
    if (sources.includes('alerts')) await fromAlerts({ gmail, llm, settings, stats, now: at });
    if (sources.includes('funded')) await fromFunding(http, stats, at);
    if (sources.includes('web')) await fromWebSearch(llm, settings, stats, mode);
    log.info('discover done', stats);
    return stats;
  }, { ttlSeconds: 1800, onBusy: () => ({ skipped: 'another discovery run is in progress' }) });
}

export { MAX_POST_AGE_DAYS };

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
