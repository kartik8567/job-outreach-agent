// ICP + credibility score, 0-100, in five parts. A company is researched and written to only at or above the
// threshold in Settings (65 by default). Almost everything is free code checks on the company's own homepage,
// its job posts and the funding headline; a small Haiku call is made only when the site text is ambiguous.
//   Real company (25)    own working website, not parked, company named on it, consistent name
//   Builds software (20) sells or runs a software product or platform
//   Startup stage (20)   Seed to Series C or known investors / accelerator, founded 2015+, roughly 5-500 people
//   Hires engineers (20) software roles on a job board or careers page, or an active public GitHub org
//   Fit (15)             stack overlap with Kartik, and Delhi NCR / Bengaluru / India / remote-to-India
// Hard skips (with a visible reason, any score): staffing agencies, IT services / outsourcing, training and
// coaching, non-software businesses, hardware / materials labs, big established companies, rumour headlines,
// scam job posts.
import { query } from '../db/pool.js';
import { config } from '../config.js';
import { providers } from '../providers/index.js';
import { getSettings, logEvent, recordUsage, setStage } from '../lib/store.js';
import { normalizeDomain } from '../lib/domain.js';
import { htmlToText } from '../lib/html.js';
import { isBigCompany, RUMOUR } from '../sources/funding.js';
import { rulesFrom } from '../lib/icp-rules.js';
import { costUsd } from '../lib/pricing.js';
import { checkSite } from './website.js';
import { domainMatchesName } from './domains.js';

export const ICP_PARTS = [
  { key: 'real', label: 'Real company', max: 25 },
  { key: 'software', label: 'Builds software', max: 20 },
  { key: 'stage', label: 'Startup stage', max: 20 },
  { key: 'hires', label: 'Hires engineers', max: 20 },
  { key: 'fit', label: 'Fit', max: 15 },
];

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const reCache = new Map();
function phraseRe(p) {
  if (!reCache.has(p)) reCache.set(p, new RegExp(`(?<![a-z0-9])${esc(p).replace(/\s+/g, '[\\s-]+')}(?![a-z0-9])`, 'i'));
  return reCache.get(p);
}
// Distinct phrases of a list found in a text.
export function hits(list, text) {
  const t = String(text || '');
  return (list || []).filter((p) => p && phraseRe(p).test(t));
}

const SOFTWARE_ROLE = /\b(software|engineer|developer|sde|backend|back-end|frontend|front-end|full[- ]?stack|devops|sre|data engineer|ml engineer|machine learning|platform engineer|mobile|android|ios|programmer)\b/i;
const CAREERS_LINK = /\/(careers?|jobs?|join(-us)?|work-with-us|hiring|openings|open-positions)(\/|$|\?|#)/i;
const ATS_LINK = /(greenhouse\.io|lever\.co|ashbyhq\.com|workable\.com|keka\.com|zohorecruit\.|smartrecruiters\.com|recruitee\.com|freshteam\.com|breezy\.hr|darwinbox|wellfound\.com\/company)/i;
const HIRING_TEXT = /\b(we'?re hiring|we are hiring|join our team|join us|open positions|open roles|current openings|careers at)\b/i;

// Scam job posts: fees or deposits, contact only via Telegram / WhatsApp / a personal mailbox, unpaid work,
// "earn X a week", no company named.
const SCAM_RULES = [
  [/\b(registration|training|security|joining|processing|onboarding|kit|application)\s+(fee|fees|deposit|charges?)\b|\bpay (a |an |the )?(fee|deposit)\b|\brefundable deposit\b|\bpay to (join|apply)\b/i, 'asks the applicant to pay a fee or deposit'],
  [/\b(contact|message|ping|reach|apply|dm)\b[^.\n]{0,40}\b(telegram|whatsapp)\b|\btelegram\b[^.\n]{0,20}@|\bt\.me\//i, 'asks applicants to contact them only on Telegram / WhatsApp'],
  [/\b(unpaid internship|unpaid intern|no stipend|without stipend|unpaid role|work for free)\b/i, 'unpaid work'],
  [/\bearn\s+(?:up to\s+)?(?:₹|rs\.?\s?|inr\s?|\$)\s?[\d,.]+\s*k?\s*(?:\+\s*)?(?:per|a|\/|every)\s*(?:week|day|hour)\b|\bwork from home and earn\b|\bearn money from home\b/i, '"earn X a week" style pay claims'],
];
const PERSONAL_MAIL = /\b[a-z0-9._%+-]+@(gmail|yahoo|hotmail|outlook|rediffmail|proton(mail)?)\.(com|in|me)\b/i;

export function scamReason(posts = [], companyName = '') {
  for (const p of posts) {
    const text = `${p.title || ''}\n${p.description || ''}`;
    for (const [re, why] of SCAM_RULES) if (re.test(text)) return `Looks like a scam job post: ${why}`;
    if (PERSONAL_MAIL.test(text) && /\b(send|mail|email|apply|cv|resume)\b/i.test(text)) return 'Looks like a scam job post: applications go to a personal mailbox, not a company address';
  }
  if (!String(companyName || '').trim() || /^(confidential|undisclosed|stealth|hiring company|company|client|our client|anonymous)$/i.test(String(companyName).trim())) {
    return 'Looks like a scam job post: no company is named';
  }
  return null;
}

const ROUND_RE = /\b(pre-seed|pre seed|seed|angel|pre-series [a-f]|series [a-f]|bridge|debt|growth equity|growth round|ipo|listed)\b/i;
function roundOf(c, text) {
  const r = String(c.funding?.round || '').toLowerCase() || (ROUND_RE.exec(`${c.funding?.title || ''} ${text.slice(0, 4000)}`)?.[1] || '').toLowerCase();
  return r.replace('pre seed', 'pre-seed');
}

// Headcount only from wording about their own team ("used by 50,000 people" is customers, not staff).
const HEADCOUNT = /\b(?:team of\s*(\d[\d,]*)\s*\+?|(\d[\d,]*)\s*\+?\s*(?:employees|team members|member team|strong team|engineers on (?:the|our) team|staff))\b/i;
const BIG_HEADCOUNT = /\b(\d{1,3}(?:,\d{3})+|\d{4,})\s*\+?\s*(?:employees|team members|staff)\b/i;
const FOUNDED = /\b(?:founded|established|started|incorporated|since|est\.)\s*(?:in\s*)?((?:19|20)\d\d)\b/i;
// Only the company describing itself as listed: "public companies trust us" on a startup's site must not count.
const LISTED = /\b(listed on (the )?(nse|bse|nasdaq|nyse)|nasdaq:\s*[a-z]+|nyse:\s*[a-z]+|(?:is|are|we're) (?:a )?publicly (?:traded|listed))\b/i;
const INDIA = /\b(india|indian|mumbai|pune|hyderabad|chennai|kolkata|ahmedabad|jaipur|kochi|chandigarh|indore|coimbatore|bhubaneswar|remote[^.\n]{0,15}india)\b/i;
const REMOTE = /\b(remote|work from anywhere|distributed team|fully distributed)\b/i;
const INDIAN_FEEDS = /^funding:(inc42|yourstory|google news)$/i;

// Everything the score is computed from, gathered by gatherIcpInput(). Pure: no network, no DB.
// input: { name, domain, track, source, funding, careersUrl, githubUrl, site, pages, jobPosts, brief, now }
//   site: { status, reachable, blocked, parked, placeholder, named, redirected, title, description, text, links }
export function scoreIcp(input, { rules: rawRules, threshold = 65 } = {}) {
  const rules = rulesFrom(rawRules);
  const now = input.now ? new Date(input.now) : new Date();
  const c = input;
  const site = c.site || null;
  const posts = c.jobPosts || [];
  const brief = c.brief || null;
  const headline = c.funding?.title || '';
  const strongText = [c.name, headline, site?.title, site?.description, brief?.what_they_build?.text, brief?.who_for?.text].filter(Boolean).join(' \n ');
  const siteText = [site?.text, ...(c.pages || []).map((p) => p.text)].filter(Boolean).join('\n').slice(0, 40000);
  const postText = posts.map((p) => `${p.title}\n${p.location || ''}\n${p.description || ''}`).join('\n').slice(0, 20000);
  const bodyText = `${siteText}\n${postText}`;
  const allText = `${strongText}\n${bodyText}`;
  const parts = Object.fromEntries(ICP_PARTS.map((p) => [p.key, { ...p, points: 0, reasons: [] }]));
  const add = (key, pts, why) => { parts[key].points += pts; if (why) parts[key].reasons.push(why); };

  // ---- Real company (25)
  if (!c.domain) add('real', 0, 'No website of its own was found');
  else if (!site) add('real', 0, 'Website not checked yet');
  else if (site.blocked || [401, 403, 429, 503].includes(site.status)) add('real', 8, `${c.domain} exists but refuses automated reading (${site.blocked || `HTTP ${site.status}`})`);
  else if (!site.reachable) add('real', 0, `${c.domain} did not load${site.status ? ` (HTTP ${site.status})` : ''}`);
  else {
    if (site.parked) add('real', 0, `${c.domain} looks parked or for sale`);
    else {
      add('real', 10, `${c.domain} loads`);
      if (site.placeholder) add('real', 2, 'but it is only a placeholder page ("coming soon")');
      else add('real', 6, 'with real content, not parked');
      if (site.named) add('real', 6, `the site names ${c.name}`);
      else parts.real.reasons.push(`the site does not clearly name ${c.name}`);
      if (domainMatchesName(c.domain, c.name) || site.named === 'title') add('real', 3, 'name and domain are consistent');
    }
    if (site.redirected) parts.real.reasons.push('the site redirects to another domain');
  }

  // ---- Builds software (20)
  const swStrong = hits(rules.software, strongText);
  // An AI-named company or an .ai / .io / .app / .dev domain counts as one strong software signal.
  if (/\.(ai|io|app|dev)$/i.test(c.domain || '') || /\b(ai|\.ai)$/i.test(String(c.name || '').trim())) swStrong.push(`${/\.(ai|io|app|dev)$/i.test(c.domain || '') ? c.domain.split('.').pop() : 'ai'} name`);
  const swBody = hits(rules.software, bodyText).filter((x) => !swStrong.includes(x));
  const swHits = [...swStrong, ...swBody];
  const swRaw = swStrong.length * 2 + swBody.length;
  const swPts = swRaw >= 6 ? 20 : swRaw >= 4 ? 16 : swRaw >= 2 ? 10 : swRaw >= 1 ? 5 : 0;
  add('software', swPts, swHits.length ? `Software signals: ${swHits.slice(0, 6).join(', ')}` : 'No sign of a software product on its site or posts');

  // ---- Startup stage (20)
  const round = roundOf(c, siteText);
  if (/^(pre-seed|seed|angel|pre-series [a-c]|series [a-c]|bridge)$/.test(round)) add('stage', 10, `${round[0].toUpperCase()}${round.slice(1)} round`);
  else if (/^series [d-f]$|growth|ipo|listed/.test(round)) add('stage', 0, `${round} is past the early stage`);
  else if (round === 'debt') add('stage', 4, 'Debt round only');
  else add('stage', 3, 'Funding stage unknown');
  const inv = hits(rules.investors, `${headline} ${c.funding?.investors || ''} ${siteText.slice(0, 15000)}`);
  if (inv.length) add('stage', 5, `Backed by / part of: ${inv.slice(0, 3).join(', ')}`);
  const founded = Number(FOUNDED.exec(siteText)?.[1] || 0);
  if (founded >= 2015 && founded <= now.getFullYear()) add('stage', 5, `Founded ${founded}`);
  else if (founded) add('stage', 0, `Founded ${founded}, before 2015`);
  else add('stage', 2, null);
  const big = BIG_HEADCOUNT.exec(siteText);
  const hm = HEADCOUNT.exec(siteText);
  const hc = Number(String(hm?.[1] || hm?.[2] || '').replace(/,/g, ''));
  if (big) add('stage', 0, `${big[1]}+ people: not a small startup`);
  else if (hc >= 5 && hc <= 500) add('stage', 5, `About ${hc} people`);
  else if (hc > 500) add('stage', 0, `About ${hc} people`);
  else add('stage', 2, null);

  // ---- Hires engineers (20)
  const swPosts = posts.filter((p) => SOFTWARE_ROLE.test(p.title || ''));
  if (swPosts.length) add('hires', 12, `${swPosts.length} software role${swPosts.length > 1 ? 's' : ''} posted (${swPosts[0].title})`);
  else if (posts.length) add('hires', 4, `Hiring, but not for software roles (${posts[0].title})`);
  const links = site?.links || [];
  const careersLink = c.careersUrl || links.find((l) => CAREERS_LINK.test(l.href) || ATS_LINK.test(l.href))?.href || null;
  if (careersLink) add('hires', 6, 'Has a careers page / job board');
  const careersPage = (c.pages || []).find((p) => p.kind === 'careers' || CAREERS_LINK.test(p.url || ''));
  if (careersPage && SOFTWARE_ROLE.test(careersPage.text || '')) add('hires', 4, 'Its careers page mentions engineering roles');
  const gh = c.githubUrl || links.map((l) => l.href).find((h) => /^https?:\/\/(www\.)?github\.com\/[A-Za-z0-9-]+\/?$/i.test(h) && !/github\.com\/(features|about|pricing|login|join|site)\/?$/i.test(h));
  if (gh) add('hires', 4, `Public GitHub: ${gh.replace(/^https?:\/\/(www\.)?/, '')}`);
  if (HIRING_TEXT.test(siteText)) add('hires', 2, 'Site says it is hiring');
  const fundedAt = c.funding?.date ? new Date(c.funding.date) : null;
  if (!parts.hires.points && fundedAt && (now - fundedAt) / 864e5 <= 120) add('hires', 4, 'Raised money in the last 4 months; usually hiring next (no roles seen yet)');
  if (!parts.hires.points) parts.hires.reasons.push('No software roles, careers page or GitHub seen');

  // ---- Fit (15)
  const stackFromBrief = (brief?.tech_stack || []).map((t) => t.name).join(' ');
  const stack = hits(rules.stack, `${bodyText}\n${stackFromBrief}`);
  if (stack.length) add('fit', Math.min(8, stack.length * 2), `Stack overlap: ${stack.slice(0, 5).join(', ')}`);
  const placeText = `${posts.map((p) => p.location || '').join(' ')} ${siteText.slice(0, 20000)} ${headline}`;
  const places = hits(rules.places, placeText);
  if (places.length) add('fit', 7, `Located in ${places.slice(0, 2).join(', ')}`);
  else if (INDIA.test(placeText)) add('fit', 5, 'India based or hiring in India');
  else if (INDIAN_FEEDS.test(c.source || '')) add('fit', 4, 'Indian startup funding news');
  else if (REMOTE.test(placeText)) add('fit', 3, 'Remote team');
  else parts.fit.reasons.push('No India or remote signal');

  for (const p of Object.values(parts)) p.points = Math.max(0, Math.min(p.max, p.points));
  const total = Object.values(parts).reduce((a, p) => a + p.points, 0);

  // ---- Hard skips
  const skip = skipReason({ c, rules, strongText, bodyText, allText, headline, siteText, swStrong, swBody, posts });
  const borderline = !skip.reason && site?.reachable && (site.text || '').length > 300
    && (Math.abs(total - threshold) <= 6 || skip.doubt);
  return {
    total,
    threshold,
    pass: !skip.reason && total >= threshold,
    parts: ICP_PARTS.map((p) => ({ key: p.key, label: p.label, points: parts[p.key].points, max: p.max, reasons: parts[p.key].reasons })),
    skip: skip.reason ? { category: skip.category, reason: skip.reason } : null,
    doubt: skip.doubt || null,
    ambiguous: !!borderline,
  };
}

function skipReason({ c, rules, strongText, bodyText, headline, siteText, swStrong, swBody, posts }) {
  const extraBig = (rules.bigCompanies || []).some((b) => { const n = c.name.toLowerCase().trim(); return n === b || n.startsWith(`${b} `); });
  if (isBigCompany(c.name) || extraBig) return { category: 'big_company', reason: `${c.name} is a large established company, not an early-stage startup` };
  if (LISTED.test(siteText.slice(0, 20000)) || BIG_HEADCOUNT.test(siteText)) return { category: 'big_company', reason: `${c.name} looks large and established (listed, or thousands of people)` };
  if (headline && RUMOUR.test(headline)) return { category: 'rumour', reason: 'Found through a rumour headline, not an announcement' };
  const scam = posts.length ? scamReason(posts, c.name) : null;
  if (scam) return { category: 'scam', reason: scam };
  const cat = (key, label) => {
    const strong = hits(rules[key], strongText);
    const body = hits(rules[key], bodyText).filter((x) => !strong.includes(x));
    return { hit: strong.length >= 1 || body.length >= 2, strong, body, label };
  };
  const softwareStrong = swStrong.length >= 1;
  const softwareSolid = swStrong.length >= 2 || (swStrong.length >= 1 && swBody.length >= 3);
  for (const [key, category, label] of [['staffing', 'staffing', 'a staffing / recruitment agency'], ['services', 'it_services', 'an IT services / outsourcing firm'], ['training', 'training', 'a training institute / coaching business']]) {
    const h = cat(key, label);
    // Services words can appear on product sites ("integrations and consulting"): body-only hits need no software focus.
    if (h.strong.length || (h.body.length >= 2 && !softwareSolid)) return { category, reason: `Looks like ${label} (${[...h.strong, ...h.body].slice(0, 3).join(', ')})` };
  }
  for (const [key, category, label] of [['nonSoftware', 'non_software', 'not a software business'], ['hardware', 'hardware', 'a hardware / materials / deep-tech company, not a software product']]) {
    const h = cat(key, label);
    if (!h.hit) continue;
    const words = [...h.strong, ...h.body].slice(0, 3).join(', ');
    if (!softwareStrong && swBody.length < 4) return { category, reason: `Looks like ${label} (${words})` };
    // Two or more category words in the title/description against a single generic software word: not software.
    if (h.strong.length >= 2 && swStrong.length <= 1 && !softwareSolid) return { category, reason: `Looks like ${label} (${words})` };
    // Three or more category words against one or two generic software words ("cloud", "app"): not software.
    if (h.strong.length + h.body.length >= 3 && swStrong.length + swBody.length <= 2 && !softwareSolid) return { category, reason: `Looks like ${label} (${words})` };
    if (!softwareSolid) return { doubt: { category, reason: `Possibly ${label} (${words}), but it also mentions software` } };
  }
  return {};
}

// ---- gathering (DB + free fetches) -------------------------------------------------------------------

// The homepage is fetched for free (robots.txt respected) unless research already stored it. Nothing is stored
// in fetched_pages, so the research fetch budget is untouched.
export async function gatherIcpInput(companyId, { fetchSite = true } = {}) {
  const { rows: [c] } = await query('SELECT * FROM companies WHERE id=$1', [companyId]);
  if (!c) return null;
  const [{ rows: posts }, { rows: pages }, { rows: [b] }] = await Promise.all([
    query('SELECT title, location, description, url, source FROM job_posts WHERE company_id=$1 ORDER BY created_at LIMIT 10', [companyId]),
    query('SELECT url, title, text FROM fetched_pages WHERE company_id=$1 AND status=200 ORDER BY id LIMIT 8', [companyId]),
    query('SELECT brief FROM research_briefs WHERE company_id=$1', [companyId]),
  ]);
  let site = null;
  if (c.domain && fetchSite) {
    const home = pages.find((p) => normalizeDomain(p.url) === c.domain && /^https?:\/\/[^/]+\/?$/.test(p.url));
    const { http } = await providers();
    site = await checkSite(http, c.website || `https://${c.domain}`, c.name, { stored: home || null });
    // One more free fetch: the careers page linked from the homepage, if research has not stored one.
    const careers = (site.links || []).find((l) => CAREERS_LINK.test(l.href) && normalizeDomain(l.href) === c.domain)?.href;
    if (careers && !pages.some((p) => CAREERS_LINK.test(p.url))) {
      try {
        const r = await http.getPage(careers);
        if (r.status === 200 && r.body) {
          pages.push({ url: careers, kind: 'careers', text: htmlToText(r.body).slice(0, 8000) });
        }
      } catch { /* careers page unreachable */ }
    }
  }
  return {
    id: c.id, name: c.name, domain: c.domain, track: c.track, source: c.source, funding: c.funding,
    careersUrl: c.careers_url, githubUrl: c.github_url, site, pages: pages.map((p) => ({ url: p.url, kind: p.kind, text: p.text || '' })),
    jobPosts: posts, brief: b?.brief || null, stage: c.stage, override: c.icp_override,
  };
}

// ---- optional Haiku check for ambiguous site text ------------------------------------------------------

export const ICP_CLASSIFY_SYSTEM = `You classify a company from the first part of its own website, for a junior software engineer deciding whether to apply.
Answer with one kind:
- software_product: it builds and sells or runs its own software product or platform (SaaS, AI product, fintech app, developer tool, consumer app, marketplace).
- it_services: outsourcing, IT services, custom development for clients, a digital or development agency.
- staffing: recruitment, staffing or placement agency.
- training: training institute, coaching, courses with placement.
- hardware: hardware, devices, materials, chips, energy, drones, aerospace or lab science, where software is not the product.
- non_software: any other business that is not software (consumer brand, food, fashion, healthcare provider, real estate, manufacturing).
- unclear: the text does not say.
Use only the text given. Keep the reason under 20 words.`;
export const ICP_CLASSIFY_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['kind', 'reason'],
  properties: { kind: { type: 'string', enum: ['software_product', 'it_services', 'staffing', 'training', 'hardware', 'non_software', 'unclear'] }, reason: { type: 'string' } },
};
const KIND_SKIP = {
  it_services: ['it_services', 'an IT services / outsourcing firm'], staffing: ['staffing', 'a staffing / recruitment agency'],
  training: ['training', 'a training institute / coaching business'], hardware: ['hardware', 'a hardware / materials / deep-tech company, not a software product'],
  non_software: ['non_software', 'not a software business'],
};
// Worst case for one classify call: ~2,500 input and 120 output tokens.
export const ICP_CALL_WORST_USD = 0.001;

async function icpCallsToday() {
  const { rows: [r] } = await query(
    `SELECT count(*)::int AS n FROM api_usage WHERE stage='icp' AND (created_at AT TIME ZONE $1)::date = (now() AT TIME ZONE $1)::date`, [config.tz]);
  return r.n;
}

export async function classifyWithModel(input, { companyId, canSpend = null } = {}) {
  if (!input.site?.text) return null;
  if ((await icpCallsToday()) >= config.limits.icpLlmPerDay) return null;
  if (canSpend && !(await canSpend(ICP_CALL_WORST_USD))) return null;
  const settings = await getSettings();
  const model = settings.models.checker;
  const { llm } = await providers();
  const text = `Company: ${input.name}\nWebsite: ${input.domain}\nTitle: ${input.site.title || ''}\n${input.funding?.title ? `News headline: ${input.funding.title}\n` : ''}${(input.jobPosts || []).length ? `Job posts: ${input.jobPosts.slice(0, 3).map((p) => p.title).join('; ')}\n` : ''}\nSite text:\n${String(input.site.text).slice(0, 2500)}`;
  const out = await llm.run('icp_classify', {
    model, system: ICP_CLASSIFY_SYSTEM, prompt: text, schema: ICP_CLASSIFY_SCHEMA, thinking: false, maxTokens: 300, effort: 'low',
    input: { name: input.name, title: input.site.title, text: input.site.text, headline: input.funding?.title || '' },
  });
  await recordUsage({ companyId, stage: 'icp', model, ...out.usage });
  return out.json || null;
}

// Applies the model's answer to a code result (only ever called for ambiguous companies).
export function withModelVerdict(result, verdict) {
  if (!verdict?.kind || verdict.kind === 'unclear') return { ...result, model: verdict || null };
  const r = structuredClone(result);
  r.model = verdict;
  if (verdict.kind === 'software_product') {
    const sw = r.parts.find((p) => p.key === 'software');
    if (sw.points < 14) { r.total += 14 - sw.points; sw.points = 14; }
    sw.reasons.push(`Model check: ${verdict.reason}`);
    r.doubt = null;
  } else {
    const [category, label] = KIND_SKIP[verdict.kind];
    r.skip = { category, reason: `Looks like ${label} (model check: ${verdict.reason})` };
  }
  r.pass = !r.skip && r.total >= r.threshold;
  return r;
}

// ---- store + gate ---------------------------------------------------------------------------------------

const PRE_EMAIL = ['found', 'domain_unverified', 'researched', 'contact_found', 'no_contact'];

// Scores one company and stores the result. With apply=true a failing company that has no email yet is skipped
// (with the reason); companies at email stage or later are only scored, never moved.
export async function screenCompany(companyId, { apply = true, useModel = true, canSpend = null, settings = null } = {}) {
  const s = settings || await getSettings();
  const input = await gatherIcpInput(companyId);
  if (!input) return null;
  let result = scoreIcp(input, { rules: s.icpRules, threshold: s.icpThreshold });
  if (useModel && (result.ambiguous || result.doubt)) {
    try {
      const verdict = await classifyWithModel(input, { companyId, canSpend });
      if (verdict) result = withModelVerdict(result, verdict);
    } catch (err) { await logEvent(companyId, 'icp_error', { error: err.message }); }
  }
  if (!result.skip && result.doubt && !result.model) {
    // No model check available: the doubt costs points instead of a skip.
    const sw = result.parts.find((p) => p.key === 'software');
    const cut = Math.min(sw.points, 6);
    sw.points -= cut; result.total -= cut;
    sw.reasons.push(result.doubt.reason);
    result.pass = result.total >= result.threshold;
  }
  const stored = {
    total: result.total, threshold: result.threshold, pass: result.pass, parts: result.parts, skip: result.skip, model: result.model || null,
    site: input.site ? { status: input.site.status, reachable: input.site.reachable, parked: input.site.parked, named: input.site.named, title: input.site.title } : null,
    checked_at: new Date().toISOString(), domain: input.domain || null,
  };
  const { rows: [prev] } = await query('SELECT icp FROM companies WHERE id=$1', [companyId]);
  if (prev?.icp?.website) stored.website = prev.icp.website;
  if (prev?.icp?.skipped_by_icp) { stored.skipped_by_icp = true; stored.skip_reason = prev.icp.skip_reason; }
  await query('UPDATE companies SET icp=$2, icp_score=$3, icp_checked_at=now() WHERE id=$1', [companyId, JSON.stringify(stored), result.total]);
  await logEvent(companyId, 'icp', { score: result.total, pass: result.pass, skip: result.skip?.reason || null });
  let action = 'scored';
  // A parked / for-sale page, or a page that never names the company, means the domain itself is wrong (an old
  // guess): before research the company goes back to "needs website" instead of being skipped for a low score.
  const wrongSite = input.site && (input.site.parked || (input.site.reachable && !input.site.named && !input.site.blocked));
  if (apply && wrongSite && !result.skip && input.stage === 'found') {
    const { clearCompanyDomain } = await import('./domains.js');
    const why = input.site.parked ? `${input.domain} is parked or for sale` : `${input.domain} does not name ${input.name}`;
    if (await clearCompanyDomain(companyId, why)) return { ...stored, action: 'website_reset', reason: why, stage: input.stage };
  }
  // Skipped earlier by the ICP and passing now (the rules improved): back to where it was.
  if (apply && result.pass && input.stage === 'skipped' && prev?.icp?.skipped_by_icp) {
    const stage = await restoreStage(companyId);
    return { ...stored, action: 'restored', stage, was: 'skipped' };
  }
  if (apply && !result.pass && !input.override && PRE_EMAIL.includes(input.stage)) {
    await skipByIcp(companyId, failReason(result));
    action = 'skipped';
  } else if (!result.pass && !PRE_EMAIL.includes(input.stage) && !['skipped', 'suppressed'].includes(input.stage)) action = 'flagged';
  return { ...stored, action, stage: input.stage };
}

export function failReason(result) {
  if (result.skip) return result.skip.reason;
  const weakest = [...result.parts].sort((a, b) => a.points / a.max - b.points / b.max).slice(0, 2)
    .map((p) => `${p.label.toLowerCase()} ${p.points}/${p.max}`);
  return `ICP score ${result.total} is below ${result.threshold} (weakest: ${weakest.join(', ')})`;
}

// The stage a company had before an automatic ICP skip, rebuilt from its data.
export async function restoreStage(companyId) {
  const { rows: [c] } = await query('SELECT domain FROM companies WHERE id=$1', [companyId]);
  const { rows: [e] } = await query(`SELECT status FROM emails WHERE company_id=$1 AND kind='initial'`, [companyId]);
  const { rows: [b] } = await query('SELECT 1 AS x FROM research_briefs WHERE company_id=$1', [companyId]);
  const { rows: [k] } = await query('SELECT 1 AS x FROM contacts WHERE company_id=$1 AND is_primary', [companyId]);
  const stage = e ? { ready: 'email_ready', drafted: 'drafted', sent: 'sent', replied: 'replied' }[e.status]
    : !c.domain ? 'domain_unverified' : b ? (k ? 'contact_found' : 'no_contact') : 'found';
  await query(`UPDATE companies SET icp = icp - 'skipped_by_icp' - 'skip_reason' WHERE id=$1`, [companyId]);
  await setStage(companyId, stage, { by: 'icp', action: 'restore', reason: 'passes the ICP now' });
  return stage;
}

export async function skipByIcp(companyId, reason) {
  await query(`UPDATE companies SET icp = COALESCE(icp, '{}'::jsonb) || jsonb_build_object('skipped_by_icp', true, 'skip_reason', $2::text) WHERE id=$1`, [companyId, reason]);
  await setStage(companyId, 'skipped', { by: 'icp', reason });
}

// Gate before research: true when the company may be researched. Uses a stored score younger than 14 days.
export async function icpGate(companyId, { canSpend = null } = {}) {
  const { rows: [c] } = await query('SELECT domain, icp, icp_score, icp_checked_at, icp_override FROM companies WHERE id=$1', [companyId]);
  if (!c) return false;
  if (c.icp_override) return true;
  const s = await getSettings();
  // A score is only reused for the website it was made from: a new or corrected domain is scored again.
  const sameSite = (c.icp?.domain || null) === (c.domain || null);
  const fresh = sameSite && c.icp_checked_at && Date.now() - new Date(c.icp_checked_at).getTime() < 14 * 864e5 && c.icp?.threshold === s.icpThreshold;
  if (fresh && c.icp?.pass) return true;
  const r = await screenCompany(companyId, { apply: true, canSpend, settings: s });
  return !!r?.pass;
}

// Cheap pre-check before any website is known: name, headline and job posts only (no fetch, no model).
export function precheckIcp({ name, funding = null, jobPosts = [] }, { rules: rawRules } = {}) {
  const rules = rulesFrom(rawRules);
  const r = scoreIcp({ name, funding, jobPosts, domain: null, site: null }, { rules, threshold: 0 });
  if (r.skip) return r.skip;
  // Without a site, a strong non-software word in the name or headline is enough.
  const strong = `${name} ${funding?.title || ''}`;
  for (const [key, category, label] of [['nonSoftware', 'non_software', 'not a software business'], ['hardware', 'hardware', 'a hardware / materials / deep-tech company, not a software product']]) {
    const h = hits(rules[key], strong);
    if (h.length && !hits(rules.software, strong).length) return { category, reason: `Looks like ${label} (${h.slice(0, 3).join(', ')})` };
  }
  return null;
}

// Re-usable spend guard for scripts: true while spent + worst <= max.
export function spendGuard(startId, maxUsd) {
  return async (worst) => {
    const { rows } = await query('SELECT * FROM api_usage WHERE id > $1', [startId]);
    return rows.reduce((s, r) => s + costUsd(r), 0) + worst <= maxUsd;
  };
}

