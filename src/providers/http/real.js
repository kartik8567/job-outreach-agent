// Polite public-web fetcher: robots.txt respected, generic user agent, one request per ~2s per host,
// timeouts, size cap, and no private/loopback hosts.
import { config } from '../../config.js';
import { parseRobots } from './robots.js';

const robotsCache = new Map(); // host -> { rules, at }
const nextSlot = new Map(); // host -> timestamp when the next request may start

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function assertPublicUrl(url) {
  const u = new URL(url);
  if (!/^https?:$/.test(u.protocol)) throw new Error(`Blocked protocol: ${u.protocol}`);
  const h = u.hostname.toLowerCase();
  if (h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal') ||
      /^(127\.|10\.|192\.168\.|169\.254\.|0\.|172\.(1[6-9]|2\d|3[01])\.)/.test(h) || h === '[::1]' || h.includes(':')) {
    throw new Error(`Blocked private host: ${h}`);
  }
  return u;
}

async function waitTurn(host, delayMs) {
  const now = Date.now();
  const at = Math.max(now, nextSlot.get(host) || 0);
  nextSlot.set(host, at + delayMs);
  if (at > now) await sleep(at - now);
}

async function rawGet(url, { accept = 'text/html,application/json;q=0.9,*/*;q=0.5', timeoutMs = 15000, maxBytes = 1_500_000 } = {}) {
  const u = assertPublicUrl(url);
  await waitTurn(u.host, config.limits.perDomainDelayMs);
  const res = await fetch(u, {
    headers: { 'user-agent': config.userAgent, accept, 'accept-language': 'en-IN,en;q=0.8' },
    redirect: 'follow',
    signal: AbortSignal.timeout(timeoutMs),
  });
  const reader = res.body?.getReader();
  const chunks = [];
  let size = 0;
  let truncated = false;
  if (reader) {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > maxBytes) { await reader.cancel(); truncated = true; break; }
      chunks.push(value);
    }
  }
  return { status: res.status, url: res.url || url, contentType: res.headers.get('content-type') || '', body: Buffer.concat(chunks).toString('utf8'), truncated };
}

async function robotsFor(u) {
  const key = `${u.protocol}//${u.host}`;
  const hit = robotsCache.get(key);
  if (hit && Date.now() - hit.at < 6 * 3600_000) return hit.rules;
  let rules;
  try {
    const r = await rawGet(`${key}/robots.txt`, { accept: 'text/plain', timeoutMs: 8000, maxBytes: 300_000 });
    // 4xx = no robots file = allowed. 5xx = be careful and treat as disallow-all.
    rules = r.status >= 500 ? { isAllowed: () => false } : parseRobots(r.status === 200 ? r.body : '');
  } catch {
    rules = { isAllowed: () => true };
  }
  robotsCache.set(key, { rules, at: Date.now() });
  return rules;
}

// For documented JSON APIs that take a POST (Jooble). The URL is never put in an error (it can hold an API key).
async function rawPostJson(url, body, { timeoutMs = 30_000, maxBytes = 10_000_000 } = {}) {
  const u = assertPublicUrl(url);
  await waitTurn(u.host, config.limits.perDomainDelayMs);
  const res = await fetch(u, {
    method: 'POST',
    headers: { 'user-agent': config.userAgent, accept: 'application/json', 'content-type': 'application/json' },
    body: JSON.stringify(body),
    redirect: 'follow',
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  if (text.length > maxBytes) throw new Error(`POST ${u.host}: response too large`);
  if (res.status !== 200) throw new Error(`POST ${u.host} -> ${res.status}`);
  try { return JSON.parse(text); } catch (err) { throw new Error(`POST ${u.host}: invalid JSON (${err.message.slice(0, 80)})`); }
}

export const realHttp = {
  name: 'real',
  // For pages on company sites: robots.txt checked first.
  async getPage(url) {
    const u = assertPublicUrl(url);
    // LinkedIn is only ever used through search results; never fetched or scraped.
    if (/(^|\.)linkedin\.com$/i.test(u.hostname)) return { status: 0, url, blocked: 'linkedin', body: '', contentType: '' };
    const rules = await robotsFor(u);
    if (!rules.isAllowed(u.pathname + u.search)) return { status: 0, url, blocked: 'robots.txt', body: '', contentType: '' };
    return rawGet(url);
  },
  // For public RSS / Atom feeds published for machine reading (funding news).
  async getText(url, { maxBytes = 5_000_000, timeoutMs = 30_000 } = {}) {
    const r = await rawGet(url, { accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.5', maxBytes, timeoutMs });
    if (r.status !== 200) throw new Error(`GET ${url} -> ${r.status}`);
    return r.body;
  },
  // For documented public JSON APIs (ATS job boards, HN Algolia).
  // Large boards (Paytm's Lever board is several MB with full descriptions) get a bigger cap and a longer
  // timeout; a response that is still cut off fails cleanly for that one board instead of a JSON parse error.
  async postJson(url, body, opts) {
    return rawPostJson(url, body, opts);
  },
  async getJson(url, { maxBytes = 25_000_000, timeoutMs = 60_000 } = {}) {
    const r = await rawGet(url, { accept: 'application/json', maxBytes, timeoutMs });
    if (r.status !== 200) throw new Error(`GET ${url} -> ${r.status}`);
    if (r.truncated) throw new Error(`GET ${url}: response larger than ${Math.round(maxBytes / 1e6)} MB, board skipped`);
    try {
      return JSON.parse(r.body);
    } catch (err) {
      throw new Error(`GET ${url}: invalid JSON (${err.message.slice(0, 80)})`);
    }
  },
};
