// Track B: startups that raised money recently, from free public RSS feeds. Parsed in code (no LLM, no
// search cost). Each feed answered HTTP 200 to a plain GET on 2026-12-17.
import { decodeEntities, htmlToText } from '../lib/html.js';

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

const VERB = /\s(raises?|raised|bags?|bagged|secures?|secured|lands?|nets?|garners?|mops up|picks up|closes?|gets)\s/i;
const MONEY = /(?:\$|₹|rs\.?\s?|inr\s?|usd\s?)\s?[\d.,]+\s?(?:mn|million|m\b|cr\b|crore|lakh|bn|billion|k\b)?|[\d.,]+\s?(?:mn|million|cr\b|crore|lakh|bn|billion)\b/i;
const ROUND = /\b(pre-seed|pre seed|seed|pre-series [a-f]|series [a-f]\d?|bridge|angel|debt|growth)\b/i;
// Not a startup raising: funds closing, market reports, roundups.
const NOT_STARTUP = /\b(fund (i|ii|iii|iv|v|vi)\b|new fund|maiden fund|fund of funds|final close|first close|corpus|vc firm|funding (falls|plunges|drops|rises|dips|report)|startups? (raised|raise|bag)|this week|weekly|roundup|funding galore|top \d+|ipo|layoffs?)\b/i;
const DESCRIPTOR = /\b(startup|start-up|maker|platform|provider|company|firm|brand|player|app|marketplace|unicorn|venture|exec(?:utive)?|founder)\b/gi;
const PREFIX = /^(exclusive|funding alert|startup news|breaking|update|report)\s*:\s*/i;

// "Former Flipkart Exec Anil Goteti's Scapia Raises $9 Mn In Seed Funding" -> "Scapia"
export function companyFromHeadline(headline) {
  const m = VERB.exec(` ${headline} `);
  if (!m) return null;
  let s = ` ${headline} `.slice(0, m.index).trim().replace(PREFIX, '');
  s = s.split(/:\s+/).pop();
  s = s.split(/[’']s\s+/).pop();
  const desc = [...s.matchAll(DESCRIPTOR)].pop();
  if (desc) {
    const rest = s.slice(desc.index + desc[0].length).trim();
    if (rest) s = rest;
  }
  s = s.replace(/^(the|india'?s|indian|bengaluru-based|delhi-based|mumbai-based|[a-z]+-based)\s+/i, '').replace(/[,"“”]/g, '').trim();
  const words = s.split(/\s+/);
  if (!s || words.length > 5 || !/^[A-Z0-9]/.test(s) || /\d{3,}/.test(s)) return null;
  if (/^(startups?|indian startups?|funding|investors?)$/i.test(s)) return null;
  return s;
}

export function parseFundingHeadline(title) {
  const t = String(title || '').trim();
  if (NOT_STARTUP.test(t)) return null;
  // "X Ventures raises ₹619 Cr" is an investor closing a fund, not a startup raising a round.
  if (/\b(ventures|capital|partners|fund|investments|advisors|vc)\s+(raises|closes|announces|marks|bags|secures)\b/i.test(t)) return null;
  if (!VERB.test(` ${t} `)) return null;
  if (!MONEY.test(t) && !ROUND.test(t) && !/\bfunding\b/i.test(t)) return null;
  const company = companyFromHeadline(t);
  if (!company) return null;
  const amount = (t.match(MONEY) || [null])[0];
  const round = (t.match(ROUND) || [null])[0];
  const inv = /\b(?:[Ll]ed [Bb]y|[Ff]rom|[Bb]acked [Bb]y)\s+([A-Z][^,;]+?)(?=\s+(?:to|for|in|at|as)\s|[,;]|\s*$)/.exec(t);
  return {
    company,
    amount: amount ? amount.trim() : null,
    round: round ? round.toLowerCase().replace(/\bseries\b/, 'Series').replace(/series ([a-f])/i, (_, l) => `Series ${l.toUpperCase()}`) : null,
    investors: inv ? inv[1].trim() : null,
  };
}

// Google News titles end with " - Publisher".
const stripPublisher = (title, feed) => (feed === 'Google News' ? title.replace(/\s+-\s+[^-]+$/, '') : title);

// Funding items from one feed's XML, newest first, only those published within maxAgeDays.
export function fundingItems(xml, { feed = 'RSS', now = new Date(), maxAgeDays = 60 } = {}) {
  const out = [];
  for (const it of parseRss(xml)) {
    const headline = stripPublisher(it.title, feed);
    const f = parseFundingHeadline(headline);
    if (!f) continue;
    const d = it.pubDate ? new Date(it.pubDate) : null;
    if (!d || Number.isNaN(d.getTime())) continue;
    const age = (now - d) / 864e5;
    if (age > maxAgeDays || age < -1) continue;
    out.push({ ...f, date: d.toISOString().slice(0, 10), url: it.link, title: headline, summary: it.description, source: feed, publisher: it.publisher || feed });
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
