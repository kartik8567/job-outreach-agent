// Track B: startups that raised money recently, from free public RSS feeds. Parsed in code (no LLM, no
// search cost). Each feed answered HTTP 200 to a plain GET on 2026-12-17.
import { decodeEntities, htmlToText } from '../lib/html.js';
import { isJunkCompanyName } from '../lib/names.js';

const GNEWS = (q) => `https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=en-IN&gl=IN&ceid=IN:en`;
export const FUNDING_FEEDS = [
  { name: 'Inc42', url: 'https://inc42.com/buzz/feed/' },
  { name: 'YourStory', url: 'https://yourstory.com/category/funding/feed' },
  { name: 'TechCrunch', url: 'https://techcrunch.com/tag/funding/feed/' },
  { name: 'Google News', url: GNEWS('startup raises seed funding India') },
  { name: 'Google News', url: GNEWS('"Series A" India startup raises') },
  { name: 'Google News', url: GNEWS('pre-seed funding India startup') },
];

const tag = (xml, name) => {
  const m = new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)</${name}>`, 'i').exec(xml);
  if (!m) return '';
  return decodeEntities(m[1].replace(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/, '$1')).trim();
};

// Minimal RSS 2.0 reader: [{ title, link, pubDate, description, publisher }]
export function parseRss(xml) {
  return [...String(xml || '').matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)].map(([, it]) => ({
    title: decodeEntities(tag(it, 'title')).replace(/\s+/g, ' ').trim(),
    link: tag(it, 'link'),
    pubDate: tag(it, 'pubDate'),
    description: htmlToText(tag(it, 'description')).slice(0, 600),
    publisher: tag(it, 'source') || null,
  }));
}

const VERB_WORDS = 'raises?|raised|bags?|bagged|secures?|secured|lands?|nets?|garners?|mops up|picks up|closes?|gets';
const VERB = new RegExp(`\\s(${VERB_WORDS})\\s`, 'i');
const HAS_VERB = new RegExp(`\\b(${VERB_WORDS})\\b`, 'i');
// Plural verb forms: "A, B and C raise ..." names several startups.
const PLURAL_VERB = /^(raise|bag|secure|land|net|garner|mop up|pick up|close|get)$/i;
const MONEY = /(?:\$|₹|rs\.?\s?|inr\s?|usd\s?)\s?[\d.,]+\s?(?:mn|million|m\b|cr\b|crore|lakh|bn|billion|k\b)?|[\d.,]+\s?(?:mn|million|cr\b|crore|lakh|bn|billion)\b/i;
const ROUND = /\b(pre-seed|pre seed|seed|pre-series [a-f]|series [a-f]\d?|bridge|angel|debt|growth)\b/i;
// Not a startup raising: funds closing, market reports, weekly totals.
const NOT_STARTUP = /\b(fund (i|ii|iii|iv|v|vi)\b|new fund|maiden fund|fund of funds|final close|first close|corpus|vc firm|funding (falls|plunges|drops|rises|dips|report)|startups? (raised|raise|bag)|this week|weekly|funding galore|top \d+|ipo|layoffs?)\b/i;
// Rumours are not announcements: "DeepSeek reportedly raises $15B".
export const RUMOUR = /\b(reportedly|rumou?r(?:s|ed)?|in talks|said to be|is said to|sources say|could raise|may raise|might raise|likely to raise|mulls|weighs)\b/i;
const DESCRIPTOR = /\b(startup|start-up|maker|platform|provider|company|firm|brand|player|app|marketplace|unicorn|venture|exec(?:utive)?|founder|manufacturer|operator|developer)s?\b/gi;
// "Funding Wrap: A, B, C raise ...", "Startup News: X raises ..., Y gets ...".
const ROUNDUP_LABEL = /\b(funding|wrap|round-?up|digest|deals?|news|brief|daily|startups?)\b/i;
// "Y Combinator-backed", "YC backed", "Bengaluru-based", "IIT Delhi-incubated" ...
const BACKED_PREFIX = /^.*[\s-](?:backed|based|founded|incubated|headquartered|supported|owned)\s+/i;
const TRAILING = /\s+(?:reportedly|officially|successfully|finally|quietly|now|also|today|has|have|had|is|will|just|set|plans?|aims?|looking|in talks|to)$/i;
// All-caps marker words that are not names: "Live2.ai, Rotoris, CHOSEN".
const UPPER_NOISE = new Set(['EXCLUSIVE', 'BREAKING', 'CHOSEN', 'SELECTED', 'FEATURED', 'UPDATE', 'UPDATES', 'NEW', 'WATCH', 'LIVE', 'ALERT',
  'TRENDING', 'REPORT', 'FUNDING', 'NEWS', 'JUST', 'TOP', 'HOT', 'PICK', 'PICKS']);
// Words that never make a startup's name on their own ("Bengaluru startup", "Indian startup", "edtech platform").
const GENERIC = new Set(`a an the this that its two three four five several some indian india homegrown local global early-stage
  stealth mode startup startups start-up company companies firm firms platform brand player app maker provider venture unicorn
  based backed new ai tech deeptech fintech edtech healthtech insurtech agritech agtech proptech legaltech cleantech climatetech
  climate spacetech foodtech saas b2b b2c d2c ev gaming ecommerce e-commerce consumer enterprise logistics health healthcare food
  beauty fashion robotics drone semiconductor defence defense space payments lending wealth insurance mobility sector iit alumni ex
  former founders founder women-led bengaluru bangalore delhi ncr mumbai gurugram gurgaon noida hyderabad chennai pune
  kolkata ahmedabad jaipur kochi chandigarh indore us uk chinese american european singapore dubai`.split(/\s+/).filter(Boolean));
// Large or established companies (and foreign AI labs) are not early-stage Indian startups to write to.
const BIG_COMPANIES = ['deepseek', 'openai', 'anthropic', 'bytedance', 'tiktok', 'alibaba', 'ant group', 'google', 'alphabet', 'deepmind',
  'microsoft', 'meta', 'amazon', 'apple', 'nvidia', 'tesla', 'spacex', 'xai', 'mistral', 'tencent', 'baidu', 'samsung', 'softbank',
  'moonshot', 'zhipu', 'perplexity', 'databricks', 'stripe', 'reliance', 'jio', 'tata', 'infosys', 'wipro', 'tcs', 'hcl', 'hcltech',
  'adani', 'mahindra', 'flipkart', 'paytm', 'phonepe', 'zomato', 'eternal', 'swiggy', 'ola', "byju's", 'byjus', 'airtel', 'bharti airtel', 'oyo'];
// Businesses that are not tech companies (hospitals, rehab centres, schools, restaurants, food brands, NGOs), unless the
// headline itself says the business is tech ("Clinics On Cloud", "AI clinic software").
const NON_TECH = /\b(hospitals?|clinics?|rehabilitation|rehab|de-?addiction|nursing homes?|diagnostic (?:centre|center|lab)s?|schools?|colleges?|coaching (?:centre|center|institute)s?|restaurants?|caf[eé]s?|qsr|bakery|bakeries|desserts?|ice[- ]creams?|cloud kitchens?|food brand|foods|foodworks|snacks?|beverages?|brewer(?:y|ies)|ngo|non-?profit|charit(?:y|able)|hotels?|resorts?)\b/i;
const TECH_SIGNAL = /\b(tech|technolog(?:y|ies)|ai|software|saas|apps?|platform|cloud|digital|online|internet|fintech|healthtech|edtech|foodtech|agritech|insurtech|proptech|deeptech|data|analytics|api|robotics?|automation|marketplace|e-?commerce)\b|\.(?:ai|io|tech|app)\b/i;

const words = (s) => String(s || '').trim().split(/\s+/).filter(Boolean);
const lowerKey = (s) => String(s || '').toLowerCase().replace(/’/g, "'").replace(/\s+/g, ' ').trim();
const isNoiseWord = (w) => w === w.toUpperCase() && UPPER_NOISE.has(w.replace(/[^A-Z]/g, ''));

export function isBigCompany(name) {
  const n = lowerKey(name);
  return BIG_COMPANIES.some((b) => n === b || n.startsWith(`${b} `));
}

export function isGenericName(name) {
  const w = lowerKey(name).split(/[\s-]+/).map((x) => x.replace(/'s$/, '')).filter(Boolean);
  return !w.length || w.every((x) => GENERIC.has(x));
}

export function isNonTech(headline, name = '') {
  const t = `${name} ${headline}`;
  return NON_TECH.test(t) && !TECH_SIGNAL.test(t);
}

// Prefixes in front of the startup's name: possessives, descriptors, "X-backed", "the".
function stripPrefixes(subject) {
  let s = String(subject || '').trim();
  s = s.split(/[’']s\s+/).pop();
  const desc = [...s.matchAll(DESCRIPTOR)].pop();
  if (desc) {
    const rest = s.slice(desc.index + desc[0].length).trim();
    if (rest) s = rest;
  }
  const unbacked = ` ${s}`.replace(BACKED_PREFIX, '').trim();
  if (unbacked) s = unbacked;
  s = s.replace(/^(the|india'?s|indian|[a-z]+-based)\s+/i, '');
  return s.trim();
}

// One candidate name -> a clean name, or null when it is not a usable startup name.
export function cleanCompanyName(raw) {
  let s = String(raw || '').replace(/[,"“”]/g, ' ').replace(/\s+/g, ' ').trim();
  s = words(s).filter((w) => !isNoiseWord(w)).join(' ');
  for (let prev = null; prev !== s;) { prev = s; s = s.replace(TRAILING, '').trim(); }
  s = s.replace(/^the\s+/i, '').trim();
  if (!s || words(s).length > 5 || !/^[A-Z0-9]/.test(s) || /\d{3,}/.test(s)) return null;
  if (isGenericName(s) || isBigCompany(s) || isJunkCompanyName(s)) return null;
  return s;
}

// Names in the subject of one clause. Several names ("A, B and C raise") are split; if any part is not a clean
// name the clause is dropped rather than guessed.
function namesInSubject(subject, verb) {
  const s = stripPrefixes(subject);
  const several = /,/.test(s) || (/\s(?:and|&)\s/.test(s) && PLURAL_VERB.test(verb));
  const parts = several ? s.split(/\s*,\s*(?:and\s+)?|\s+and\s+|\s*&\s*/) : [s];
  const out = [];
  for (const p of parts.map((x) => x.trim()).filter(Boolean)) {
    if (several && words(p).every(isNoiseWord)) continue;
    const name = cleanCompanyName(several ? stripPrefixes(p) : p);
    if (!name) return [];
    out.push(name);
  }
  return out;
}

function roundOf(text) {
  const round = (text.match(ROUND) || [null])[0];
  return round ? round.toLowerCase().replace(/\bseries\b/, 'Series').replace(/series ([a-f])/i, (_, l) => `Series ${l.toUpperCase()}`) : null;
}

// Clauses of a headline: "VyomIC Raises $11.5M, SpaceRelays Gets ₹8.58 Cr" has two; "Curium raises $9 mn led by
// General Catalyst, Nexus Venture Partners" has one (the part after the comma has no subject and verb of its own).
function clausesOf(text) {
  const out = [];
  for (const seg of text.split(/\s*[;,]\s+/)) {
    const m = VERB.exec(` ${seg} `);
    const subject = m ? ` ${seg} `.slice(0, m.index).trim() : '';
    const startsNew = out.length > 0 && m && HAS_VERB.test(out[out.length - 1]) && /^[A-Z0-9]/.test(subject) && words(subject).length <= 6;
    if (!out.length || startsNew) out.push(seg);
    else out[out.length - 1] += `, ${seg}`;
  }
  return out;
}

// Every startup a funding headline announces: [{ company, amount, round, investors, roundup }]. Empty when the
// headline is a fund close, a market report, a rumour, a big established company, a non-tech business, or a list
// of names that cannot be split cleanly.
export function parseFundingHeadlines(title) {
  const t = String(title || '').replace(/\s+/g, ' ').trim();
  if (!t || NOT_STARTUP.test(t) || RUMOUR.test(t)) return [];
  // "X Ventures raises ₹619 Cr" is an investor closing a fund, not a startup raising a round.
  if (/\b(ventures|capital|partners|fund|investments|advisors|vc)\s+(?:to\s+|set to\s+|plans to\s+)?(raise|raises|close|closes|announce|announces|marks|bags|secures|launch|launches)\b/i.test(t)) return [];
  if (/\b(first|second|third|fourth|fifth|sixth|seventh|maiden|debut|new|latest)\s+fund\b/i.test(t)) return [];
  if (!VERB.test(` ${t} `)) return [];
  if (!MONEY.test(t) && !ROUND.test(t) && !/\bfunding\b/i.test(t)) return [];
  let body = t.replace(/^(exclusive|funding alert|breaking|update|report)\s*:\s*/i, '');
  let roundup = false;
  const label = /^([^:]{2,40}):\s+(.+)$/.exec(body);
  if (label && !VERB.test(` ${label[1]} `)) { roundup = ROUNDUP_LABEL.test(label[1]); body = label[2]; }
  const clauses = clausesOf(body);
  const out = [];
  for (const clause of clauses) {
    const m = VERB.exec(` ${clause} `);
    if (!m) continue;
    if (clauses.length > 1 && !MONEY.test(clause) && !ROUND.test(clause) && !/\b(funding|capital|round)\b/i.test(clause)) continue;
    const names = namesInSubject(` ${clause} `.slice(0, m.index).trim(), m[1]);
    if (!names.length) continue;
    // A list of names shares one headline: the amount and round cannot be attributed to any one of them.
    const shared = names.length > 1;
    const amount = shared ? null : (clause.match(MONEY) || [null])[0];
    const inv = shared ? null : /\b(?:[Ll]ed [Bb]y|[Ff]rom|[Bb]acked [Bb]y)\s+([A-Z][^,;]+?)(?=\s+(?:to|for|in|at|as)\s|[,;]|\s*$)/.exec(clause);
    for (const company of names) {
      if (isNonTech(clause, company)) continue;
      out.push({ company, amount: amount ? amount.trim() : null, round: shared ? null : roundOf(clause), investors: inv ? inv[1].trim() : null, roundup: roundup || shared || clauses.length > 1 });
    }
  }
  const seen = new Set();
  return out.filter((x) => { const k = lowerKey(x.company); if (seen.has(k)) return false; seen.add(k); return true; });
}

// Why a headline gives no startup to write to, in plain words (for the activity log).
export function rejectReason(title) {
  const t = String(title || '').replace(/\s+/g, ' ').trim();
  const why = [];
  if (NOT_STARTUP.test(t)) why.push('a fund close or market report');
  if (RUMOUR.test(t)) why.push('a rumour, not an announcement');
  const m = VERB.exec(` ${t.replace(/^[^:]{2,40}:\s+/, '')} `);
  let subject = m ? stripPrefixes(` ${t.replace(/^[^:]{2,40}:\s+/, '')} `.slice(0, m.index)) : '';
  for (let prev = null; prev !== subject;) { prev = subject; subject = subject.replace(TRAILING, '').trim(); }
  if (subject && isBigCompany(subject)) why.push('a large established company');
  if (isNonTech(t, subject)) why.push('not a tech business');
  if (subject && isGenericName(subject)) why.push('a description, not a company name');
  if (/,/.test(subject)) why.push('a roundup of several companies');
  return why.length ? why.join('; ') : 'no clean startup name in the headline';
}

// The first startup in a headline, or null.
export function parseFundingHeadline(title) {
  const [first] = parseFundingHeadlines(title);
  if (!first) return null;
  const { roundup, ...rest } = first;
  return rest;
}

// "Former Flipkart Exec Anil Goteti's Scapia Raises $9 Mn In Seed Funding" -> "Scapia"
export function companyFromHeadline(headline) {
  return parseFundingHeadline(headline)?.company || null;
}

// Google News titles end with " - Publisher".
const stripPublisher = (title, feed) => (feed === 'Google News' ? title.replace(/\s+-\s+[^-]+$/, '') : title);

// Funding items from one feed's XML, newest first, only those published within maxAgeDays.
export function fundingItems(xml, { feed = 'RSS', now = new Date(), maxAgeDays = 60 } = {}) {
  const out = [];
  for (const it of parseRss(xml)) {
    const headline = stripPublisher(it.title, feed);
    const found = parseFundingHeadlines(headline);
    if (!found.length) continue;
    const d = it.pubDate ? new Date(it.pubDate) : null;
    if (!d || Number.isNaN(d.getTime())) continue;
    const age = (now - d) / 864e5;
    if (age > maxAgeDays || age < -1) continue;
    for (const { roundup, ...f } of found) {
      out.push({ ...f, date: d.toISOString().slice(0, 10), url: it.link, title: headline, summary: it.description, source: feed, publisher: it.publisher || feed });
    }
  }
  return out.sort((a, b) => b.date.localeCompare(a.date));
}

const key = (name) => String(name || '').toLowerCase().replace(/[^a-z0-9]/g, '');

export async function fetchFundingNews(http, { now = new Date(), maxAgeDays = 60, feeds = FUNDING_FEEDS } = {}) {
  const items = [];
  const errors = [];
  for (const f of feeds) {
    try { items.push(...fundingItems(await http.getText(f.url), { feed: f.name, now, maxAgeDays })); } catch (err) { errors.push(`${f.name}: ${err.message}`); }
  }
  // One entry per startup: the newest article wins.
  const seen = new Map();
  for (const it of items.sort((a, b) => b.date.localeCompare(a.date))) if (!seen.has(key(it.company))) seen.set(key(it.company), it);
  return { items: [...seen.values()], errors };
}
