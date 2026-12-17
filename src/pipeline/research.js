// Stage 2: research one company. Our own polite crawler reads a few public pages of their site
// (robots.txt respected), then Claude (web search + web fetch) adds news, LinkedIn posts seen in search
// results and GitHub. Every fact in the stored brief must carry a source URL we actually saw.
import { query } from '../db/pool.js';
import { config } from '../config.js';
import { providers } from '../providers/index.js';
import { webSearchTool, webFetchTool } from '../providers/llm/tools.js';
import { htmlToText, titleOf, linksOf, emailsOf } from '../lib/html.js';
import { normalizeDomain, hostOf } from '../lib/domain.js';
import { getSettings, setStage, recordUsage, logEvent } from '../lib/store.js';
import { loadProfile, profileItems } from '../lib/profile.js';
import { RESEARCH_NOTES_SYSTEM, RESEARCH_STRUCTURE_SYSTEM, BRIEF_SCHEMA } from './prompts.js';

const PAGE_KINDS = [
  ['about', /\/(about|about-us|company|who-we-are|our-story)\b/i],
  ['careers', /\/(careers?|jobs|join|join-us|work-with-us|hiring)\b/i],
  ['contact', /\/(contact|contact-us|reach-us)\b/i],
  ['blog', /\/(blog|engineering|tech-blog|news|press|newsroom)\b/i],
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

async function storePage(companyId, url, res) {
  const text = htmlToText(res.body).slice(0, 50_000);
  const emails = emailsOf(res.body);
  await query(
    `INSERT INTO fetched_pages(company_id, url, status, title, text, emails) VALUES ($1,$2,$3,$4,$5,$6)
     ON CONFLICT (company_id, url) DO UPDATE SET status=EXCLUDED.status, title=EXCLUDED.title, text=EXCLUDED.text,
       emails=EXCLUDED.emails, fetched_at=now()`,
    [companyId, cleanUrl(url), res.status, titleOf(res.body), text, emails],
  );
  return { url: cleanUrl(url), title: titleOf(res.body), text, emails, status: res.status };
}

// Reads the homepage plus up to (limit - 1) key pages on the same domain.
export async function crawlSite(company, { limit = 6 } = {}) {
  const { http } = await providers();
  const home = company.website || `https://${company.domain}`;
  const pages = [];
  const tried = new Set();
  const get = async (url) => {
    const key = cleanUrl(url);
    if (tried.has(key) || pages.length >= limit) return null;
    tried.add(key);
    try {
      const res = await http.getPage(url);
      if (res.blocked) { await logEvent(company.id, 'robots_blocked', { url }); return null; }
      if (res.status !== 200 || !/html|text/i.test(res.contentType || 'text/html')) return null;
      if (normalizeDomain(res.url || url) !== company.domain) return null; // redirected off-site
      const page = await storePage(company.id, url, res);
      pages.push(page);
      return { page, html: res.body };
    } catch (err) {
      await logEvent(company.id, 'fetch_error', { url, error: err.message });
      return null;
    }
  };
  const first = await get(home);
  const links = first ? linksOf(first.html, home).filter((l) => normalizeDomain(l.href) === company.domain) : [];
  for (const [, re] of PAGE_KINDS) {
    const hit = links.find((l) => re.test(new URL(l.href).pathname));
    if (hit) await get(hit.href);
  }
  // Common paths when the homepage does not link them (pages only; emails are never guessed).
  const origin = new URL(home).origin;
  for (const p of ['/about', '/careers', '/contact']) {
    if (!pages.some((x) => x.url.includes(p))) await get(`${origin}${p}`);
  }
  return pages;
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

export async function researchCompany(companyId) {
  const { llm } = await providers();
  const settings = await getSettings();
  const model = settings.models.research;
  const { rows: [company] } = await query('SELECT * FROM companies WHERE id=$1', [companyId]);
  if (!company) throw new Error(`Company ${companyId} not found`);
  const { rows: jobPosts } = await query('SELECT url, title, location, description, match_reason FROM job_posts WHERE company_id=$1 ORDER BY created_at', [companyId]);
  const pages = await crawlSite(company, { limit: config.limits.maxFetchesPerCompany });
  const items = profileItems(loadProfile());

  // Keep the request small (Haiku 5.5's price steps up above 100k prompt tokens).
  const budget = Math.floor(config.limits.maxPromptChars / 4);
  const perPage = Math.max(800, Math.floor(budget / Math.max(1, pages.length + jobPosts.length)));
  const prompt = [
    `Company: ${company.name}`, `Website: ${company.website}`, `Domain: ${company.domain}`,
    `Today: ${new Date().toISOString().slice(0, 10)}`,
    '', 'Open job posts we found:',
    ...jobPosts.map((j) => `- ${j.title} (${j.location}) ${j.url}\n  ${excerpt(j.description, Math.min(perPage, 2000))}`),
    '', 'Pages already read from their site (you may web_fetch these or links on them for more detail):',
    ...pages.map((p) => `- ${p.url} | ${p.title || ''}\n  ${excerpt(p.text, Math.min(perPage, 2500))}`),
    '', `Search budget: ${config.limits.maxSearchesPerCompany} searches. Suggested searches: "${company.name} news 2026", "${company.name} LinkedIn", "${company.name} engineering blog OR github".`,
  ].join('\n');

  const notes = await llm.run('research_notes', {
    model, system: RESEARCH_NOTES_SYSTEM, prompt, effort: 'medium',
    tools: [
      webSearchTool(config.limits.maxSearchesPerCompany),
      webFetchTool(config.limits.maxFetchesPerCompany, config.limits.webFetchMaxContentTokens),
    ],
    input: { company, pages, jobPosts },
  });
  await recordUsage({ companyId, stage: 'research', model, ...notes.usage });

  const itemList = items.map((i) => `${i.id}: ${i.where}: ${i.text}`).join('\n');
  const structured = await llm.run('research_structure', {
    model, system: RESEARCH_STRUCTURE_SYSTEM, schema: BRIEF_SCHEMA, effort: 'low',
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
  const { brief, dropped } = validateBrief(structured.json || {}, allowed, items);
  if (!brief.what_they_build && !brief.recent.length) throw new Error('Research found no sourced facts about this company');

  const sources = [
    ...pages.map((p) => ({ url: p.url, title: p.title, kind: 'site' })),
    ...notes.sources.map((s) => ({ url: s.url, title: s.title, kind: s.kind, emails: s.text ? emailsOf(s.text) : [] })),
  ];
  await query(
    `INSERT INTO research_briefs(company_id, brief, sources, dropped, model, usage) VALUES ($1,$2,$3,$4,$5,$6)
     ON CONFLICT (company_id) DO UPDATE SET brief=EXCLUDED.brief, sources=EXCLUDED.sources, dropped=EXCLUDED.dropped,
       model=EXCLUDED.model, usage=EXCLUDED.usage, updated_at=now()`,
    [companyId, brief, JSON.stringify(sources), JSON.stringify(dropped), model, { notes: notes.usage, structure: structured.usage }],
  );
  await query(
    `UPDATE companies SET linkedin_url=COALESCE($2, linkedin_url), github_url=COALESCE($3, github_url),
       careers_url=COALESCE(careers_url, $4), updated_at=now() WHERE id=$1`,
    [companyId, brief.linkedin_url, brief.github_url, brief.careers_url || pages.find((p) => /career|jobs|join/.test(p.url))?.url || null],
  );
  await setStage(companyId, 'researched', { facts: brief.recent.length + brief.tech_stack.length, dropped: dropped.length, host: hostOf(company.website) });
  return { brief, dropped, pages: pages.length };
}
