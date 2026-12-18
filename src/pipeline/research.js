// Stage 2: research one company. Our own polite crawler reads public pages of their site (robots.txt
// respected) and their public GitHub repos (GitHub's free JSON API). Then Claude writes notes from them.
// How much Claude may spend on top depends on the research mode (see RESEARCH_MODES in config.js):
// free = no web search, a couple of web fetches on their own domain / GitHub only; lean = one search only
// when their own pages are thin; deep = the original 3 searches. Every fact in the stored brief must carry
// a source URL we actually saw.
import { query } from '../db/pool.js';
import { config, modeCaps } from '../config.js';
import { providers } from '../providers/index.js';
import { webSearchTool, webFetchTool } from '../providers/llm/tools.js';
import { htmlToText, titleOf, linksOf, emailsOf } from '../lib/html.js';
import { normalizeDomain, hostOf } from '../lib/domain.js';
import { getSettings, setStage, recordUsage, logEvent, usedTools } from '../lib/store.js';
import { loadProfile, profileItems } from '../lib/profile.js';
import { RESEARCH_NOTES_SYSTEM, RESEARCH_STRUCTURE_SYSTEM, BRIEF_SCHEMA } from './prompts.js';

// Order matters: the crawler reads them in this order until its page limit.
const PAGE_KINDS = [
  ['about', /\/(about|about-us|company|who-we-are|our-story)\b/i],
  // Founders / CEO / CTO are usually named here (used to find a founder's own published address).
  ['team', /\/(team|our-team|founders|leadership|people)\b/i],
  ['careers', /\/(careers?|jobs|join|join-us|work-with-us|hiring)\b/i],
  ['contact', /\/(contact|contact-us|reach-us)\b/i],
  ['blog', /\/(blog|engineering|tech-blog|tech|insights)\b/i],
  ['press', /\/(press|newsroom|news|media|announcements)\b/i],
  ['product', /\/(product|products|platform|solutions|customers)\b/i],
];

export function cleanUrl(u) {
  try {
    const x = new URL(u);
    x.hash = '';
    for (const k of [...x.searchParams.keys()]) if (/^utm_|^ref$|^fbclid$|^gclid$/i.test(k)) x.searchParams.delete(k);
    return x.toString().replace(/\/$/, '');
  } catch {
    return String(u || '').replace(/\/$/, '');
  }
}

async function savePage(companyId, { url, status, title, text, emails }) {
  await query(
    `INSERT INTO fetched_pages(company_id, url, status, title, text, emails) VALUES ($1,$2,$3,$4,$5,$6)
     ON CONFLICT (company_id, url) DO UPDATE SET status=EXCLUDED.status, title=EXCLUDED.title, text=EXCLUDED.text,
       emails=EXCLUDED.emails, fetched_at=now()`,
    [companyId, cleanUrl(url), status, title, text, emails],
  );
  return { url: cleanUrl(url), title, text, emails, status };
}

async function storePage(companyId, url, res) {
  return savePage(companyId, { url, status: res.status, title: titleOf(res.body), text: htmlToText(res.body).slice(0, 50_000), emails: emailsOf(res.body) });
}

// Reads the homepage plus key pages on the same domain (about, careers, contact, blog, press, product).
// Returns the pages and every link seen on them (used to find the GitHub org and blog posts).
export async function crawlSiteDetailed(company, { limit = 6 } = {}) {
  const { http } = await providers();
  const home = company.website || `https://${company.domain}`;
  const pages = [];
  const links = [];
  const tried = new Set();
  const get = async (url, kind) => {
    const key = cleanUrl(url);
    if (tried.has(key) || pages.length >= limit) return null;
    tried.add(key);
    try {
      const res = await http.getPage(url);
      if (res.blocked) { await logEvent(company.id, 'robots_blocked', { url }); return null; }
      if (res.status !== 200 || !/html|text/i.test(res.contentType || 'text/html')) return null;
      if (normalizeDomain(res.url || url) !== company.domain) return null; // redirected off-site
      const page = await storePage(company.id, url, res);
      page.kind = kind;
      pages.push(page);
      links.push(...linksOf(res.body, url).map((l) => ({ ...l, from: kind })));
      return { page, html: res.body };
    } catch (err) {
      await logEvent(company.id, 'fetch_error', { url, error: err.message });
      return null;
    }
  };
  const first = await get(home, 'home');
  const own = (l) => { try { return normalizeDomain(l.href) === company.domain; } catch { return false; } };
  const homeLinks = first ? links.filter(own) : [];
  // The careers page the job board gave us, when it is on the company's own domain.
  if (company.careers_url && normalizeDomain(company.careers_url) === company.domain) await get(company.careers_url, 'careers');
  for (const [kind, re] of PAGE_KINDS) {
    if (pages.some((p) => p.kind === kind)) continue;
    const hit = homeLinks.find((l) => re.test(new URL(l.href).pathname));
    if (hit) await get(hit.href, kind);
  }
  // Common paths when the homepage does not link them (pages only; emails are never guessed).
  const origin = new URL(home).origin;
  for (const [kind, p] of [['about', '/about'], ['careers', '/careers'], ['contact', '/contact']]) {
    if (!pages.some((x) => x.kind === kind || x.url.includes(p))) await get(`${origin}${p}`, kind);
  }
  return { pages, links };
}

export async function crawlSite(company, opts) {
  return (await crawlSiteDetailed(company, opts)).pages;
}

const GITHUB_RESERVED = new Set(['features', 'about', 'orgs', 'sponsors', 'login', 'join', 'topics', 'collections', 'marketplace', 'pricing', 'enterprise', 'apps', 'site', 'security', 'customer-stories', 'readme', 'explore', 'settings']);

// The company's GitHub org, when their own site links to it.
export function githubOrgFrom(links) {
  for (const l of links) {
    const m = /^https?:\/\/(?:www\.)?github\.com\/([A-Za-z0-9][A-Za-z0-9-]{0,38})(?:\/|$|\?)/i.exec(l.href || '');
    if (m && !GITHUB_RESERVED.has(m[1].toLowerCase())) return m[1];
  }
  return null;
}

// Free: GitHub's public REST API (no key; 60 requests an hour is plenty for 5 companies a day).
async function readGithub(company, org) {
  const { http } = await providers();
  try {
    const repos = await http.getJson(`https://api.github.com/users/${encodeURIComponent(org)}/repos?sort=pushed&per_page=10&type=owner`);
    if (!Array.isArray(repos) || !repos.length) return null;
    const live = repos.filter((r) => !r.fork && !r.archived).slice(0, 8);
    const text = [`Public repositories of ${org}, most recently pushed first:`,
      ...live.map((r) => `- ${r.name}${r.language ? ` (${r.language})` : ''}, last pushed ${String(r.pushed_at || '').slice(0, 10)}, ${r.stargazers_count || 0} stars: ${r.description || 'no description'}`)].join('\n');
    const page = await savePage(company.id, { url: `https://github.com/${org}`, status: 200, title: `${org} on GitHub`, text, emails: [] });
    page.kind = 'github';
    return page;
  } catch (err) {
    await logEvent(company.id, 'fetch_error', { url: `https://github.com/${org}`, error: err.message });
    return null;
  }
}

export async function fundingPage(company) {
  const f = company.funding;
  const text = [`${f.title}.`, f.summary || '', `Published ${f.date} (${f.publisher || f.source}).`,
    [f.round && `Round: ${f.round}`, f.amount && `Amount: ${f.amount}`, f.investors && `Investors: ${f.investors}`].filter(Boolean).join('. ')].filter(Boolean).join(' ');
  const page = await savePage(company.id, { url: f.url, status: 200, title: f.title, text, emails: [] });
  page.kind = 'news';
  return page;
}

// Lines repeated across several pages are menus, footers and cookie banners: drop them from what the model reads.
const BOILERPLATE_RE = /\b(cookies?|privacy policy|terms of (use|service)|all rights reserved|subscribe to|sign up|log ?in|accept all|©)\b/i;
export function stripBoilerplate(pages) {
  const seen = new Map();
  const lines = (t) => [...new Set(String(t || '').split('\n').map((l) => l.trim()).filter(Boolean))];
  for (const p of pages) for (const l of lines(p.text)) seen.set(l, (seen.get(l) || 0) + 1);
  const repeated = (l) => pages.length >= 3 && seen.get(l) >= 2 && l.length < 160;
  return pages.map((p) => ({ ...p, text: lines(p.text).filter((l) => !repeated(l) && !(l.length < 120 && BOILERPLATE_RE.test(l))).join('\n') }));
}

const MONTH_NAMES = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MON = '(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\\.?';
// [regex, (match) => [year, monthIndex, day]]
const DATE_RES = [
  [new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+${MON},?\\s+(20\\d\\d)\\b`, 'gi'), (m) => [m[3], MONTH_NAMES.indexOf(m[2].toLowerCase()), m[1]]],
  [new RegExp(`\\b${MON}\\s+(?:(\\d{1,2})(?:st|nd|rd|th)?,?\\s+)?(20\\d\\d)\\b`, 'gi'), (m) => [m[3], MONTH_NAMES.indexOf(m[1].toLowerCase()), m[2] || 1]],
  [/\b(20\d\d)-(\d\d)-(\d\d)\b/g, (m) => [m[1], Number(m[2]) - 1, m[3]]],
];

// Lean mode's test for "their own pages are thin": dated items from the last 12 months on the homepage,
// about, blog, press/news pages and GitHub. Each distinct recent date counts as one specific fact.
export function siteFactCount(pages, now = new Date()) {
  const since = new Date(now.getTime() - 365 * 864e5);
  const dates = new Set();
  for (const p of pages) {
    if (!['home', 'blog', 'press', 'github', 'about', 'news'].includes(p.kind)) continue;
    const text = String(p.text || '');
    for (const [re, parts] of DATE_RES) {
      for (const m of text.matchAll(re)) {
        const [y, mo, d] = parts(m).map(Number);
        if (mo < 0 || mo > 11 || d < 1 || d > 31) continue;
        const date = new Date(Date.UTC(y, mo, d));
        if (date >= since && date <= now) dates.add(date.toISOString().slice(0, 10));
      }
    }
  }
  return dates.size;
}

function excerpt(s, n) {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n)}...` : t;
}

export function validateBrief(raw, allowedUrls, items) {
  const ok = (u) => !!u && allowedUrls.has(cleanUrl(u));
  const dropped = [];
  const keep = (arr, label) => (arr || []).filter((f) => {
    if (ok(f.source_url)) return true;
    dropped.push({ section: label, ...f, why: 'source URL was not seen during research' });
    return false;
  });
  const itemIds = new Set(items.map((i) => i.id));
  const brief = {
    what_they_build: ok(raw.what_they_build?.source_url) ? raw.what_they_build : null,
    who_for: ok(raw.who_for?.source_url) ? raw.who_for : null,
    recent: keep(raw.recent, 'recent'),
    tech_stack: keep(raw.tech_stack, 'tech_stack'),
    hooks: keep(raw.hooks, 'hooks').filter((h) => {
      if (itemIds.has(h.resume_item_id)) return true;
      dropped.push({ section: 'hooks', ...h, why: 'resume item does not exist' });
      return false;
    }),
    contacts: keep(raw.contacts, 'contacts'),
    people: keep(raw.people, 'people'),
    linkedin_url: raw.linkedin_url && /linkedin\.com\/company\//i.test(raw.linkedin_url) ? raw.linkedin_url : null,
    github_url: raw.github_url && /github\.com\/[^/]+\/?$/i.test(raw.github_url) && ok(raw.github_url) ? raw.github_url : null,
    careers_url: ok(raw.careers_url) ? raw.careers_url : null,
  };
  for (const k of ['what_they_build', 'who_for']) if (raw[k] && !brief[k]) dropped.push({ section: k, ...raw[k], why: 'source URL was not seen during research' });
  return { brief, dropped };
}

// Keeps the brief short: the writer only needs a few of each.
export const BRIEF_CAPS = { recent: 4, tech_stack: 8, hooks: 3, contacts: 5, people: 4 };
export function capBrief(raw) {
  const out = { ...raw };
  for (const [k, n] of Object.entries(BRIEF_CAPS)) if (Array.isArray(out[k])) out[k] = out[k].slice(0, n);
  return out;
}


async function reusableNotes(companyId, mode) {
  const { rows: [e] } = await query(
    `SELECT detail FROM events WHERE company_id=$1 AND kind='research_notes' AND created_at > now() - interval '3 days'
     AND NOT EXISTS (SELECT 1 FROM research_briefs b WHERE b.company_id=$1 AND b.updated_at > events.created_at)
     ORDER BY id DESC LIMIT 1`, [companyId]);
  if (!e?.detail?.text) return null;
  // Notes from a cheaper mode are not reused for a deep run (that is the point of asking for deep).
  if (mode === 'deep' && e.detail.mode && e.detail.mode !== 'deep') return null;
  return { text: e.detail.text, sources: e.detail.sources || [], usage: {} };
}

// How many searches this research run may make. Hard caps, counted from recorded usage, so retries and
// repeat runs never exceed them. Lean mode searches only when the company's own pages are thin.
export async function searchBudget({ companyId, mode, dailyLimit, siteFacts }) {
  const caps = modeCaps(mode, { dailyLimit });
  const used = await usedTools({ companyId, stage: 'research' });
  let left = Math.max(0, caps.searchesPerCompany - used.searches);
  if (left > 0 && caps.searchesPerDay != null) {
    const today = await usedTools({ stage: 'research', sinceToday: true, tz: config.tz });
    left = Math.min(left, Math.max(0, caps.searchesPerDay - today.searches));
  }
  let why = left > 0 ? `${mode} mode` : `${mode} mode: no searches left`;
  if (mode === 'lean' && left > 0 && siteFacts >= config.limits.leanMinSiteFacts) {
    left = 0;
    why = `lean mode: ${siteFacts} dated facts on their own pages, no search needed`;
  }
  return { searches: left, why, used, caps };
}

const TOOL_LINE = {
  free: 'No web search in this run (free mode). Write the notes from the pages above.',
  lean: 'No web search in this run. Write the notes from the pages above.',
  deep: 'No searches left for this company: write the notes from the pages above.',
};

export async function researchCompany(companyId, { mode: forcedMode = null } = {}) {
  const { llm } = await providers();
  const settings = await getSettings();
  const mode = forcedMode || settings.researchMode || 'free';
  const cheap = mode !== 'deep';
  const model = settings.models.research;
  const { rows: [company] } = await query('SELECT * FROM companies WHERE id=$1', [companyId]);
  if (!company) throw new Error(`Company ${companyId} not found`);
  if (!company.domain) throw new Error(`${company.name}: company website not verified yet; set it on the company page`);
  const { rows: jobPosts } = await query('SELECT url, title, location, description, match_reason FROM job_posts WHERE company_id=$1 ORDER BY created_at', [companyId]);
  // Our own crawler is free (plain HTTP), so the cheap modes read two more pages of their site (press, product).
  const crawlLimit = config.limits.maxFetchesPerCompany + (cheap ? 2 : 0);
  const { pages, links } = await crawlSiteDetailed(company, { limit: crawlLimit });
  const org = githubOrgFrom(links);
  const gh = org ? await readGithub(company, org) : null;
  if (gh) pages.push(gh);
  // Track B: the funding article is the source of the round (headline and feed summary, no extra fetch).
  if (company.funding?.url) pages.push(await fundingPage(company));
  const siteFacts = siteFactCount(pages);

  const budget = await searchBudget({ companyId, mode, dailyLimit: settings.dailyLimit, siteFacts });
  const searchesLeft = budget.searches;
  // Claude's own page fetches cost only tokens. Deep keeps the original budget (crawler reads count first);
  // free and lean allow a couple of extra pages, restricted in free mode to their own domain and GitHub.
  const fetchesLeft = cheap
    ? Math.max(0, config.limits.cheapFetchesPerCompany - budget.used.fetches)
    : Math.max(0, config.limits.maxFetchesPerCompany - pages.length - budget.used.fetches);
  const fetchDomains = mode === 'free' ? [company.domain, ...(org ? ['github.com'] : [])] : null;
  const items = profileItems(loadProfile());

  // Keep the request small (Haiku 5.5's price steps up above 100k prompt tokens; we stay far below).
  const charBudget = Math.floor(config.limits.maxPromptChars / 4);
  const perPage = Math.max(800, Math.floor(charBudget / Math.max(1, pages.length + jobPosts.length)));
  const pageCap = cheap ? 2000 : 2500;
  const readable = stripBoilerplate(pages);
  const seenUrls = new Set(pages.map((p) => p.url));
  const moreLinks = [...new Map(links
    .filter((l) => ['blog', 'press'].includes(l.from) && normalizeDomain(l.href) === company.domain && !seenUrls.has(cleanUrl(l.href)) && l.text.length > 12)
    .map((l) => [cleanUrl(l.href), l])).values()].slice(0, 12);
  const prompt = [
    `Company: ${company.name}`, `Website: ${company.website}`, `Domain: ${company.domain}`,
    `Today: ${new Date().toISOString().slice(0, 10)}`,
    '', 'Open job posts we found (already read: do not fetch these URLs again):',
    ...jobPosts.map((j) => `- ${j.title} (${j.location}) ${j.url}\n  ${excerpt(j.description, Math.min(perPage, 2000))}`),
    '', 'Pages already read from their site and GitHub:',
    ...readable.map((p) => `- ${p.url} | ${p.title || ''}\n  ${excerpt(p.text, Math.min(perPage, pageCap))}`),
    ...(moreLinks.length && fetchesLeft > 0 ? ['', 'Links on their blog / news pages (you may web_fetch the most recent one or two):', ...moreLinks.map((l) => `- ${l.text} ${cleanUrl(l.href)}`)] : []),
    '', searchesLeft > 0
      ? `Search budget: ${searchesLeft} search${searchesLeft > 1 ? 'es' : ''}, ${fetchesLeft} page fetches. ${mode === 'lean'
        ? `Their own pages are thin: use the one search for recent news or LinkedIn posts, e.g. "${company.name} news 2026".`
        : `Suggested searches: "${company.name} news 2026", "${company.name} LinkedIn", "${company.name} engineering blog OR github".`}`
      : `${TOOL_LINE[mode]}${fetchesLeft > 0 ? ` You may web_fetch up to ${fetchesLeft} more page${fetchesLeft > 1 ? 's' : ''}${fetchDomains ? ` on ${fetchDomains.join(' or ')}` : ''} (never linkedin.com).` : ''}`,
    ...(company.track === 'funded' ? ['', `This is a recently funded startup with no job post: note the funding round (date, amount, round, investors) as a fact with the article URL ${company.funding?.url || ''}, and what they are building.`] : []),
    'Keep the notes short: at most about 300 words.',
  ].join('\n');

  // Notes from an earlier attempt that failed later (e.g. at the structuring step) are reused, so a retry
  // never pays for the same searches twice.
  let notes = await reusableNotes(companyId, mode);
  if (!notes) {
    const tools = [
      ...(searchesLeft > 0 ? [webSearchTool(searchesLeft)] : []),
      ...(fetchesLeft > 0 ? [webFetchTool(fetchesLeft, config.limits.webFetchMaxContentTokens, { allowedDomains: fetchDomains })] : []),
    ];
    notes = await llm.run('research_notes', {
      model, system: RESEARCH_NOTES_SYSTEM, prompt, effort: 'low', maxTokens: cheap ? 1500 : 3000, allowTruncated: true, tools,
      input: { company, pages, jobPosts, mode },
    });
    await recordUsage({ companyId, stage: 'research', model, ...notes.usage });
    await logEvent(companyId, 'research_notes', {
      mode, site_facts: siteFacts, search_budget: searchesLeft, search_why: budget.why, text: notes.text,
      sources: notes.sources.map(({ url, title, kind, text }) => ({ url, title, kind, emails: text ? emailsOf(text) : [] })),
    });
  }

  const itemList = items.map((i) => `${i.id}: ${i.where}: ${i.text}`).join('\n');
  const structured = await llm.run('research_structure', {
    model, system: RESEARCH_STRUCTURE_SYSTEM, schema: BRIEF_SCHEMA, effort: 'low', thinking: false, maxTokens: 4000,
    prompt: `Company: ${company.name} (${company.domain})\n\nResearch notes:\n${notes.text}\n\nCandidate resume items:\n${itemList}`,
    input: { company, pages, jobPosts, profileItems: items, notes: notes.text },
  });
  await recordUsage({ companyId, stage: 'research', model, ...structured.usage });

  const allowed = new Set([
    ...pages.map((p) => cleanUrl(p.url)),
    ...jobPosts.map((j) => cleanUrl(j.url)),
    ...notes.sources.map((s) => cleanUrl(s.url)),
    cleanUrl(company.website),
  ]);
  const { brief, dropped } = validateBrief(capBrief(structured.json || {}), allowed, items);
  if (!brief.what_they_build && !brief.recent.length) throw new Error('Research found no sourced facts about this company');

  const sources = [
    ...pages.map((p) => ({ url: p.url, title: p.title, kind: p.kind === 'github' ? 'github' : 'site' })),
    ...notes.sources.map((s) => ({ url: s.url, title: s.title, kind: s.kind, emails: s.emails || (s.text ? emailsOf(s.text) : []) })),
  ];
  await query(
    `INSERT INTO research_briefs(company_id, brief, sources, dropped, model, usage) VALUES ($1,$2,$3,$4,$5,$6)
     ON CONFLICT (company_id) DO UPDATE SET brief=EXCLUDED.brief, sources=EXCLUDED.sources, dropped=EXCLUDED.dropped,
       model=EXCLUDED.model, usage=EXCLUDED.usage, updated_at=now()`,
    [companyId, brief, JSON.stringify(sources), JSON.stringify(dropped), model, { notes: notes.usage, structure: structured.usage, mode }],
  );
  await query(
    `UPDATE companies SET linkedin_url=COALESCE($2, linkedin_url), github_url=COALESCE($3, github_url),
       careers_url=COALESCE(careers_url, $4), updated_at=now() WHERE id=$1`,
    [companyId, brief.linkedin_url, brief.github_url || (gh ? gh.url : null), brief.careers_url || pages.find((p) => /career|jobs|join/.test(p.url))?.url || null],
  );
  await setStage(companyId, 'researched', { facts: brief.recent.length + brief.tech_stack.length, dropped: dropped.length, host: hostOf(company.website), mode });
  return { brief, dropped, pages: pages.length, mode, searches: searchesLeft };
}
