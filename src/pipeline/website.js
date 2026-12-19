// Finds a company's own website automatically, so Kartik only sets one by hand as a last resort. In order:
//  a. the funding article: the startup's own outbound link (news, social, investor and aggregator sites skipped);
//  b. its ATS job board (Greenhouse, Lever, Ashby, Workable ...): the company URL on the board page;
//  c. obvious domains (name.com / .ai / .in / .io / .co / .tech), accepted only when the page names the company
//     and is not parked or for sale;
//  d. at most 1 web search, only for companies that pass the cheap ICP pre-check and only when Settings allows it.
// Every candidate is fetched (robots.txt respected) and must name the company. Email addresses are never guessed.
import { query } from '../db/pool.js';
import { config } from '../config.js';
import { providers } from '../providers/index.js';
import { normalizeDomain, isPlatformHost, hostOf } from '../lib/domain.js';
import { linksOf, titleOf, htmlToText, decodeEntities } from '../lib/html.js';
import { getSettings, logEvent, recordUsage, usedTools, isSuppressed } from '../lib/store.js';
import { webSearchTool } from '../providers/llm/tools.js';
import { nameSlug, domainMatchesName, setCompanyDomain, resolveDomain } from './domains.js';

// Never a startup's own site: investors, accelerators, news, app stores, link shorteners, CDNs, government.
export const NOT_OWN_SITE = ['sequoiacap.com', 'peakxv.com', 'accel.com', 'blume.vc', 'lsvp.com', 'lightspeedvp.com', 'elevationcapital.com',
  'nexusvp.com', 'kalaari.com', 'matrixpartners.in', 'z47.com', 'antler.co', 'techstars.com', '100x.vc', 'venturecatalysts.in', 'bettercapital.vc',
  'stellarisvp.com', 'chiratae.com', 'primevp.in', 'infoedge.in', 'surgeahead.com', 'generalcatalyst.com', 'a16z.com', 'tigerglobal.com',
  'specialeinvest.com', 'iimaventures.com', 'rainmatter.com', 'a91partners.com', 'rtp.vc', 'rtpglobal.com', 'vertexventures.com', 'prosus.com',
  'yournest.in', 'transitionvc.com', 'earlybird.com', 'apple.com', 'play.google.com', 'apps.apple.com', 'bit.ly', 't.co', 't.me', 'wa.me',
  'whatsapp.com', 'telegram.me', 'amazon.com', 'amazon.in', 'amzn.to', 'gstatic.com', 'googleapis.com', 'googletagmanager.com', 'cloudflare.com',
  'wordpress.com', 'wp.com', 'gravatar.com', 'doubleclick.net', 'pinterest.com', 'threads.net', 'vimeo.com', 'spotify.com', 'substack.com',
  'feedburner.com', 'ndtv.com', 'hindustantimes.com', 'thehindu.com', 'indianexpress.com', 'financialexpress.com', 'news18.com', 'zeebiz.com',
  'cnbctv18.com', 'forbesindia.com', 'forbes.com', 'reuters.com', 'bloomberg.com', 'theverge.com', 'venturebeat.com', 'gov.in', 'nic.in',
  'medianama.com', 'the-ken.com', 'trak.in', 'startupstorymedia.com', 'startuptalky.com', 'outlookbusiness.com', 'businesstoday.in',
  'indiatoday.in', 'theprint.in', 'scroll.in', 'thequint.com', 'yahoo.com', 'msn.com', 'bing.com', 'apnews.com', 'bbc.com', 'cnbc.com',
  'fortune.com', 'wsj.com', 'ft.com', 'nytimes.com', 'economictimes.com', 'etnownews.com', 'startupnews.fyi', 'entrepreneur.com',
  'dealstreetasia.com', 'techinasia.com', 'pitchbook.com', 'cbinsights.com', 'producthunt.com', 'f6s.com', 'angellist.com', 'dnb.com',
  // news and data sites the 1-search finder returned or is likely to return
  'ciol.com', 'cxotoday.com', 'dealroom.co', 'zoominfo.com', 'owler.com', 'apollo.io', 'rocketreach.co', 'signalhire.com', 'leadiq.com',
  'lusha.com', 'contactout.com', 'datanyze.com', 'theorg.com', 'growjo.com', 'craft.co', 'golden.com', 'startup-seeker.com',
  'startupseeker.com', 'startuphub.ai', 'indianstartupnews.com', 'startuppedia.in', 'siliconindia.com', 'techgraph.co', 'techobserver.in',
  'expresscomputer.in', 'dqindia.com', 'newsbytesapp.com', 'techcircle.in', 'thecaptable.com', 'businessinsider.in', 'firstpost.com',
  'deccanherald.com', 'telegraphindia.com', 'outlookindia.com', 'theweek.in', 'prnewswire.com', 'businesswire.com', 'globenewswire.com',
  'einpresswire.com', 'eu-startups.com', 'sifted.eu', 'tech.eu', 'dailyhunt.in', 'inshorts.com', 'gadgets360.com', 'thestartupmag.com',
  'indiaai.gov.in', 'startupindia.gov.in', 'yahoo.co.in', 'linkedin.com', 'privco.com', 'similarweb.com', 'builtwith.com'];

// A homepage that reads like news, a data site or a company directory. Such sites mention many companies,
// so finding the company's name on them proves nothing.
const NEWS_WORDS = /\b(latest news|breaking news|top stories|trending stories|subscribe to (?:our )?newsletter|editor'?s? (?:pick|choice)|press releases?|newsletter|journalism|published on|read more)\b/gi;
const DIRECTORY_WORDS = /\b(company profile|employees|headquarters|annual revenue|competitors|funding rounds|total funding|contact (?:info|information|details)|org chart|similar companies|tech stack)\b/gi;
const FUNDING_WORDS = /\b(raises|raised|secures|bags|funding round|seed round|series [a-e]|pre-seed)\b/gi;
const NEWSY_TITLE = /\b(news|media|times|magazine|daily|journal|insider|wire|herald|tribune|chronicle|digest|report|today)\b/i;
export function looksLikeNewsOrDirectory(site) {
  const t = `${site.title || ''} ${site.description || ''} ${String(site.text || '').slice(0, 20000)}`;
  const count = (re) => new Set((t.match(re) || []).map((m) => m.toLowerCase())).size;
  const fund = (t.match(FUNDING_WORDS) || []).length;
  const brand = String(site.siteName || site.title || '').split(/[|\-–—:]/)[0];
  if (count(NEWS_WORDS) >= 3) return 'news site';
  if (count(DIRECTORY_WORDS) >= 3) return 'company directory or data site';
  if (fund >= 5) return 'news site (many funding stories)';
  if (NEWSY_TITLE.test(brand) && fund >= 1) return 'news site';
  return null;
}

export function isNotOwnSite(urlOrHost) {
  const d = normalizeDomain(urlOrHost);
  if (!d || isPlatformHost(d)) return true;
  const h = hostOf(urlOrHost) || d;
  return NOT_OWN_SITE.some((x) => d === x || h === x || h.endsWith(`.${x}`));
}

// Parked, for-sale and placeholder pages.
const PARKED = /\b(domain (name )?(is |may be )?for sale|buy this domain|this domain (name )?(is|may be) (for sale|available|parked)|parked (free|domain|page)|domain parking|hugedomains|sedoparking|sedo\.com|dan\.com|afternic|make an offer on this domain|inquire about this domain|related searches|account (has been )?suspended|this site is not available)\b/i;
const PLACEHOLDER = /\b(coming soon|under construction|launching soon|website is on its way|default web page|welcome to nginx|it works!|index of \/)\b/i;

const key = (s) => String(s || '').toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]/g, '');
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Name keys for fuzzy matching: "Quickhyre AI" -> quickhyreai, quickhyre; "The Healthy Binge" -> healthybinge.
export function nameKeys(name) {
  const full = key(String(name || '').replace(/^the\s+/i, ''));
  const short = nameSlug(name);
  const trimmed = full.replace(/(technologies|technology|tech|labs?|ai|inc|india|hq|app)$/, '');
  return [...new Set([full, short, trimmed].filter((k) => k && k.length >= 3))];
}

// 'title' when the page title / site name carries the name, 'text' when the body does (twice, or once on a
// domain that matches the name), else null.
export function siteNameMatches(name, { title = '', siteName = '', text = '', domain = '' }) {
  const keys = nameKeys(name);
  if (!keys.length) return null;
  const head = key(`${title} ${siteName}`);
  if (keys.some((k) => head.includes(k))) return 'title';
  const words = String(name || '').replace(/^the\s+/i, '').split(/\s+/).filter(Boolean).map(escapeRe);
  if (!words.length) return null;
  const re = new RegExp(`(?<![a-z0-9])${words.join('[\\s-]*')}(?![a-z0-9])`, 'gi');
  const n = (String(text).slice(0, 20000).match(re) || []).length;
  if (n >= 2 || (n >= 1 && domain && domainMatchesName(domain, name))) return 'text';
  return null;
}

// Fetches a site's homepage (or uses a stored copy) and says whether it is a working site that names the company.
export async function checkSite(http, url, name, { stored = null } = {}) {
  const want = normalizeDomain(url);
  const out = { url, domain: want, status: 0, reachable: false, blocked: null, parked: false, placeholder: false, named: null, redirected: false, title: '', description: '', text: '', links: [] };
  let body = null;
  if (stored) {
    out.status = 200; out.title = stored.title || ''; out.text = stored.text || '';
  } else {
    let res;
    try { res = await http.getPage(/^https?:/i.test(url) ? url : `https://${url}`); } catch (err) { out.error = err.message; return out; }
    out.status = res.status;
    if (res.blocked) { out.blocked = res.blocked; return out; }
    if (res.status !== 200 || !res.body) return out;
    body = res.body;
    out.redirected = normalizeDomain(res.url || url) !== want;
    out.finalDomain = normalizeDomain(res.url || url);
    out.title = titleOf(body) || '';
    out.description = decodeEntities((/<meta[^>]+(?:name|property)=["'](?:og:)?description["'][^>]*content=["']([^"']*)/i.exec(body) || [])[1] || '');
    out.siteName = decodeEntities((/property=["']og:site_name["'][^>]*content=["']([^"']+)/i.exec(body) || [])[1] || '');
    out.text = htmlToText(body).slice(0, 20000);
    out.links = linksOf(body, res.url || url).slice(0, 400);
  }
  out.reachable = true;
  const head = `${out.title} ${out.description} ${out.text.slice(0, 3000)}`;
  out.parked = PARKED.test(head) || (out.text.length < 120 && /\bdomain\b/i.test(head));
  out.placeholder = !out.parked && (PLACEHOLDER.test(`${out.title} ${out.text.slice(0, 600)}`) || out.text.length < 150);
  // A redirect to some other domain is not this company's site (unless that domain also matches the name).
  if (out.redirected && !domainMatchesName(out.finalDomain, name)) { out.named = null; return out; }
  out.named = siteNameMatches(name, { title: out.title, siteName: out.siteName, text: out.text, domain: want });
  return out;
}

const accept = (site) => site.reachable && !site.parked && site.named && !(site.redirected && !site.finalDomain);
const rootOf = (href) => { const d = normalizeDomain(href); return d ? `https://${d}` : null; };

// a. The startup's own link inside the funding article (Google News links are JS redirects: not followed).
export async function fromArticle(http, name, articleUrl, tried) {
  if (!articleUrl || /news\.google\.com/i.test(articleUrl)) return null;
  tried.push(`funding article (${hostOf(articleUrl)})`);
  let res;
  try { res = await http.getPage(articleUrl); } catch { return null; }
  if (res.status !== 200 || !res.body) return null;
  const articleDomain = normalizeDomain(articleUrl);
  const keys = nameKeys(name);
  const cands = new Map();
  for (const l of linksOf(res.body, articleUrl)) {
    const d = normalizeDomain(l.href);
    if (!d || d === articleDomain || isNotOwnSite(l.href)) continue;
    const anchor = key(l.text);
    const score = domainMatchesName(d, name) ? 2 : keys.some((k) => anchor === k || (k.length >= 5 && anchor.includes(k))) ? 1 : 0;
    if (score) cands.set(d, Math.max(cands.get(d) || 0, score));
  }
  const order = [...cands.entries()].sort((a, b) => b[1] - a[1]).map(([d]) => d).slice(0, 3);
  for (const d of order) {
    const site = await checkSite(http, `https://${d}`, name);
    if (site.reachable && cands.get(d) !== 2 && looksLikeNewsOrDirectory(site)) continue;
    if (accept(site) || (site.reachable && !site.parked && cands.get(d) === 2 && !site.redirected)) {
      return { domain: d, website: `https://${d}`, how: `linked from the funding article (${hostOf(articleUrl)})` };
    }
  }
  return null;
}

// b. The company URL on its ATS job board page.
const ATS_BOARD = [
  [/^https?:\/\/(?:job-)?boards\.greenhouse\.io\/(?:embed\/job_board\?for=)?([A-Za-z0-9_-]+)/i, (t) => [`https://job-boards.greenhouse.io/${t}`, `https://boards-api.greenhouse.io/v1/boards/${t}`]],
  [/^https?:\/\/jobs\.lever\.co\/([A-Za-z0-9_-]+)/i, (t) => [`https://jobs.lever.co/${t}`]],
  [/^https?:\/\/jobs\.ashbyhq\.com\/([A-Za-z0-9_.-]+)/i, (t) => [`https://jobs.ashbyhq.com/${t}`]],
  [/^https?:\/\/apply\.workable\.com\/([A-Za-z0-9_-]+)/i, (t) => [`https://apply.workable.com/${t}/`]],
  [/^https?:\/\/([A-Za-z0-9_-]+)\.recruitee\.com/i, (t) => [`https://${t}.recruitee.com/`]],
  [/^https?:\/\/jobs\.smartrecruiters\.com\/([A-Za-z0-9_-]+)/i, (t) => [`https://jobs.smartrecruiters.com/${t}`]],
  [/^https?:\/\/([A-Za-z0-9_-]+)\.keka\.com\/careers/i, (t) => [`https://${t}.keka.com/careers`]],
];
const URL_FIELD = /"(?:website|websiteUrl|website_url|publicWebsite|companyWebsite|company_url|companyUrl|homepage|homepageUrl|url)"\s*:\s*"(https?:\/\/[^"]+)"/gi;

export async function fromAtsBoard(http, name, postUrls, tried) {
  const boards = new Set();
  for (const u of postUrls) for (const [re, mk] of ATS_BOARD) { const m = re.exec(u || ''); if (m) mk(m[1]).forEach((b) => boards.add(b)); }
  if (!boards.size) return null;
  for (const b of [...boards].slice(0, 3)) {
    tried.push(`job board (${hostOf(b)})`);
    let res;
    try { res = await http.getPage(b); } catch { continue; }
    if (res.status !== 200 || !res.body) continue;
    const cands = new Set();
    for (const m of res.body.matchAll(URL_FIELD)) { const r = rootOf(m[1]); if (r && !isNotOwnSite(r)) cands.add(r); }
    for (const l of linksOf(res.body, b)) { const r = rootOf(l.href); if (r && !isNotOwnSite(r) && (domainMatchesName(r, name) || /website|home|visit/i.test(l.text) || l.text === '')) cands.add(r); }
    for (const r of [...cands].slice(0, 4)) {
      const site = await checkSite(http, r, name);
      if (accept(site)) return { domain: normalizeDomain(r), website: r, how: `company URL on its job board (${hostOf(b)})` };
    }
  }
  return null;
}

// A guessed domain must also fit what we know: an Indian site (these come from Indian funding news and job posts), or
// a word from the headline / job post on the page. Stops "kara.ai" or a namesake abroad from being taken for the startup.
const INDIA_SIGNAL = /\b(india|indian|bengaluru|bangalore|delhi|gurugram|gurgaon|noida|mumbai|pune|hyderabad|chennai|kolkata|ahmedabad|jaipur|kochi|₹|rs\.|inr|\+91)\b/i;
const CONTEXT_STOP = new Set('raises raised funding seed series round crore million pre-seed preseed led by from with the and for to in of at a an its their startup startups india indian backed capital ventures venture partners fund existing investors valuation growth equity debt'.split(' '));
export function plausibleSite(site, { name = '', context = '' } = {}) {
  if (/\.in$/i.test(site.domain || '')) return true;
  if (INDIA_SIGNAL.test(`${site.title} ${site.description} ${String(site.text).slice(0, 20000)}`)) return true;
  const own = new Set(nameKeys(name));
  const words = String(context).toLowerCase().match(/[a-z][a-z-]{4,}/g) || [];
  const text = `${site.title} ${site.text}`.toLowerCase();
  return words.some((w) => !CONTEXT_STOP.has(w) && !own.has(w) && new RegExp(`\\b${w}\\b`).test(text));
}

// c. Obvious domains for the name.
export const GUESS_TLDS = ['com', 'ai', 'in', 'io', 'co', 'tech'];
export async function fromGuesses(http, name, tried, { context = '', cands = null } = {}) {
  const raw = String(name || '').trim().toLowerCase();
  const doms = /^[a-z0-9-]+\.[a-z]{2,}$/.test(raw) ? [raw] : [];
  const keys = nameKeys(name).filter((k) => k.length >= 4 || k === key(name));
  for (const k of keys) for (const tld of GUESS_TLDS) doms.push(`${k}.${tld}`);
  const list = [...new Set(doms)].filter((d) => !isNotOwnSite(d)).slice(0, 10);
  if (list.length) tried.push(`${list.length} likely domains (${list.slice(0, 4).join(', ')}${list.length > 4 ? ' ...' : ''})`);
  for (const d of list) {
    const site = await checkSite(http, `https://${d}`, name);
    if (cands && site.reachable && !site.parked && !site.redirected && site.named) cands.push({ url: `https://${normalizeDomain(d)}`, title: site.title.slice(0, 90), why: 'names the company, but nothing on it ties it to the news or job post' });
    if (accept(site) && !site.redirected && plausibleSite(site, { name, context })) return { domain: normalizeDomain(d), website: `https://${normalizeDomain(d)}`, how: `site at ${d} names the company` };
  }
  return null;
}

// d. One web search (paid: $0.01 plus a few tokens). Only URLs that came back from the search are considered.
export const FIND_WEBSITE_SYSTEM = 'Find the official homepage of the company described: the site the company itself runs. Use one web search. Reply with that one URL on its own, or "none" if you are not sure. Never give a news article, news site, press release, social media page, investor page, job board, startup database or company directory (Crunchbase, Tracxn, ZoomInfo, Dealroom and the like), even if it is the only result.';
export const WEBSITE_SEARCH_WORST_USD = 0.02;

export async function fromSearch(http, company, { canSpend = null, tried, cands = null }) {
  const settings = await getSettings();
  const used = await usedTools({ companyId: company.id, stage: 'website' });
  if (used.searches >= 1) { tried.push('web search already used for this company'); return null; }
  const today = await usedTools({ stage: 'website', sinceToday: true, tz: config.tz });
  if (today.searches >= config.limits.websiteSearchesPerDay) { tried.push('daily website-search limit reached'); return null; }
  if (canSpend && !(await canSpend(WEBSITE_SEARCH_WORST_USD))) { tried.push('web search skipped: spend cap'); return null; }
  tried.push('1 web search');
  const { llm } = await providers();
  const model = settings.models.discover;
  const hint = company.funding?.title ? `It was in the news: "${company.funding.title}".` : (company.post_title ? `It posted a job: "${company.post_title}".` : '');
  const out = await llm.run('find_website', {
    model, system: FIND_WEBSITE_SYSTEM, prompt: `Company: ${company.name}. Indian startup. ${hint}`, effort: 'low', thinking: false,
    tools: [webSearchTool(1)], maxTokens: 600, allowTruncated: true, input: { name: company.name, hint },
  });
  await recordUsage({ companyId: company.id, stage: 'website', model, ...out.usage });
  const answer = [...String(out.text || '').matchAll(/https?:\/\/[^\s)"'<>\]]+/g)].map((m) => rootOf(m[0])).filter(Boolean);
  const fromSources = (out.sources || []).map((s) => rootOf(s.url)).filter((r) => r && domainMatchesName(r, company.name));
  const roots = [...new Set([...answer, ...fromSources])];
  const blocked = roots.filter((r) => isNotOwnSite(r));
  if (blocked.length) tried.push(`ignored news/data sites: ${blocked.map(normalizeDomain).join(', ')}`);
  const ordered = roots.filter((r) => !isNotOwnSite(r))
    .sort((a, b) => Number(domainMatchesName(b, company.name)) - Number(domainMatchesName(a, company.name)));
  for (const r of ordered.slice(0, 3)) {
    const site = await checkSite(http, r, company.name);
    const d = normalizeDomain(r);
    const newsy = site.reachable ? looksLikeNewsOrDirectory(site) : null;
    if (newsy) { tried.push(`rejected ${d}: looks like a ${newsy}`); continue; }
    const nameFits = domainMatchesName(r, company.name);
    if (accept(site) && (nameFits || site.named === 'title')) {
      return { domain: d, website: r, how: 'found with 1 web search; the site is the company\'s own and names it' };
    }
    if (site.reachable && !site.parked && !nameFits && site.named !== 'title') tried.push(`rejected ${d}: its title does not name ${company.name}`);
    if (cands && site.reachable && !site.parked && (nameFits || site.named === 'title')) cands.push({ url: r, title: site.title.slice(0, 90), why: 'came back from the web search' });
  }
  return null;
}

const SUFFIX_WORDS = new Set(['space', 'technologies', 'technology', 'tech', 'labs', 'lab', 'ai', 'private', 'limited', 'pvt', 'ltd', 'india', 'solutions', 'systems', 'software', 'inc', 'hq']);
// A known company with the same name start ("Astrobase Space Technologies" -> "Astrobase", already found).
async function knownByPrefix(name, id) {
  const { rows } = await query(`SELECT id, name, domain, website FROM companies WHERE domain IS NOT NULL AND id <> $1`, [id]);
  const k = key(name);
  for (const r of rows) {
    const rk = key(r.name);
    if (rk.length >= 5 && k.startsWith(rk) && k !== rk && domainMatchesName(r.domain, r.name)) {
      const rest = String(name).slice(r.name.length).trim().toLowerCase().split(/\s+/).filter(Boolean);
      if (rest.length && rest.every((w) => SUFFIX_WORDS.has(w.replace(/[^a-z]/g, '')))) {
        return { domain: r.domain, website: r.website, how: `same company as "${r.name}", already known` };
      }
    }
  }
  return null;
}

// Runs a-d for one company. Returns { found, tried }.
export async function resolveWebsite(company, { allowSearch = false, canSpend = null } = {}) {
  const { http } = await providers();
  const tried = [];
  const cands = [];
  const { rows: posts } = await query('SELECT url, title FROM job_posts WHERE company_id=$1 ORDER BY created_at LIMIT 5', [company.id]);
  const basic = await resolveDomain({ name: company.name, postUrl: posts.find((p) => !/news\.google\.com/i.test(p.url))?.url || null });
  if (basic) return { found: basic, tried: ['known company / seed list / job post link'] };
  const prefix = await knownByPrefix(company.name, company.id);
  if (prefix) return { found: prefix, tried: ['known companies'] };
  const found = await fromArticle(http, company.name, company.funding?.url, tried)
    || await fromAtsBoard(http, company.name, posts.map((p) => p.url), tried)
    || await fromGuesses(http, company.name, tried, { context: [company.funding?.title, ...posts.map((p) => p.title)].filter(Boolean).join(' '), cands })
    || (allowSearch ? await fromSearch(http, { ...company, post_title: posts[0]?.title }, { canSpend, tried, cands }) : null);
  if (!found && !allowSearch) tried.push('web search off (Settings: "Allow 1 search to find a website")');
  const rejected = company.icp?.website?.rejected || null;
  const candidates = [...new Map(cands.filter((c) => normalizeDomain(c.url) !== rejected).map((c) => [normalizeDomain(c.url), c])).values()].slice(0, 3);
  return { found, tried, candidates };
}

// Funded track at discovery time: the free steps only (article link, then obvious domains).
export async function resolveFundedDomain({ name, articleUrl = null, headline = '' }) {
  const viaArticle = articleUrl && !/news\.google\.com/i.test(articleUrl) ? articleUrl : null;
  const r = await resolveDomain({ name, postUrl: viaArticle });
  if (r) return r;
  const { http } = await providers();
  const tried = [];
  return await fromArticle(http, name, viaArticle, tried) || await fromGuesses(http, name, tried, { context: headline });
}

// Every company still waiting for a website: pre-check, then a-d. Job-board listings that stay anonymous are
// skipped (credible sources only); funded startups that stay unresolved wait for Kartik.
export async function autoResolveWebsites({ canSpend = null, limit = 50, ids = null } = {}) {
  const { precheckIcp, skipByIcp } = await import('./icp.js');
  const settings = await getSettings();
  const { rows } = await query(
    `SELECT c.* FROM companies c WHERE c.stage='domain_unverified' AND ($2::bigint[] IS NULL OR c.id = ANY($2::bigint[])) ORDER BY c.id LIMIT $1`, [limit, ids]);
  const report = { cleared: [], merged: [], skipped: [], needsOwner: [] };
  for (const c of rows) {
    const { rows: posts } = await query('SELECT title, location, description, url, source FROM job_posts WHERE company_id=$1', [c.id]);
    const pre = precheckIcp({ name: c.name, funding: c.funding, jobPosts: posts }, { rules: settings.icpRules });
    if (pre && !c.icp_override) {
      await skipByIcp(c.id, pre.reason);
      report.skipped.push({ id: c.id, name: c.name, reason: pre.reason });
      continue;
    }
    const { found, tried, candidates } = await resolveWebsite(c, { allowSearch: settings.websiteSearchOn, canSpend });
    await logEvent(c.id, 'website_search', { found: found?.domain || null, how: found?.how || null, tried });
    if (found && !(await isSuppressed(found.domain))) {
      const out = await setCompanyDomain(c.id, found);
      (out.merged ? report.merged : report.cleared).push({ id: c.id, name: c.name, domain: found.domain, how: found.how });
      continue;
    }
    await query(`UPDATE companies SET icp = jsonb_set(COALESCE(icp, '{}'::jsonb), '{website}', $2::jsonb) WHERE id=$1`,
      [c.id, JSON.stringify({ tried, candidates, rejected: c.icp?.website?.rejected || null, at: new Date().toISOString() })]);
    if (c.track === 'job' && !c.icp_override) {
      const why = 'Anonymous job-board listing: no company website could be found (credible sources only)';
      await skipByIcp(c.id, why);
      report.skipped.push({ id: c.id, name: c.name, reason: why });
    } else report.needsOwner.push({ id: c.id, name: c.name, tried, candidates });
  }
  return report;
}

// One click from the company page: every automatic method again, with the one web search allowed for this
// company even when the Settings toggle is off (Kartik asked for it), within today's budget.
export async function findWebsiteNow(companyId, { canSpend = null } = {}) {
  const { rows: [c] } = await query('SELECT * FROM companies WHERE id=$1', [companyId]);
  if (!c) throw Object.assign(new Error('Not found'), { status: 404 });
  if (c.stage !== 'domain_unverified') throw Object.assign(new Error('This company already has a website'), { status: 409 });
  const { found, tried, candidates } = await resolveWebsite(c, { allowSearch: true, canSpend });
  await logEvent(c.id, 'website_search', { found: found?.domain || null, how: found?.how || null, tried, by: 'kartik' });
  if (found && !(await isSuppressed(found.domain))) {
    const out = await setCompanyDomain(c.id, found);
    return { found: found.domain, how: found.how, merged: !!out.merged, mergedInto: out.merged ? out.id : null };
  }
  await query(`UPDATE companies SET icp = jsonb_set(COALESCE(icp, '{}'::jsonb), '{website}', $2::jsonb) WHERE id=$1`,
    [c.id, JSON.stringify({ tried, candidates, rejected: c.icp?.website?.rejected || null, at: new Date().toISOString(), searched: true })]);
  return { found: null, tried, candidates };
}
