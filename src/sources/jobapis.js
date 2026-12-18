// Two keyed job-search APIs for India, both optional (no key = the source is skipped with a note):
//   Adzuna  https://api.adzuna.com/v1/api/jobs/in/search/1  (env ADZUNA_APP_ID + ADZUNA_APP_KEY)
//   Jooble  POST https://jooble.org/api/{key}              (env JOOBLE_API_KEY)
// A handful of requests per daily pass (his roles in Delhi NCR, Bengaluru and remote India), one at a time.
// Posts are mapped to the same job model as every other source and go through the same filters. Neither API
// gives the employer's website, so the company is parked until the automatic website finder confirms its site.
// Keys are never logged: errors are reported without the request URL.
import { htmlToText } from '../lib/html.js';

export const ADZUNA_BASE = 'https://api.adzuna.com/v1/api/jobs/in/search/1';
export const JOOBLE_BASE = 'https://jooble.org/api/';
// One request per place: the words cover his roles; matchJob decides afterwards.
export const ADZUNA_QUERIES = [
  { where: 'Delhi', label: 'Delhi' }, { where: 'Gurgaon', label: 'Gurugram' }, { where: 'Noida', label: 'Noida' },
  { where: 'Bangalore', label: 'Bengaluru' }, { where: null, what: 'remote', label: 'Remote (India)' },
];
const ADZUNA_WORDS = 'backend fullstack full-stack nodejs node.js python developer engineer sde fresher';
export const JOOBLE_QUERIES = [
  { location: 'Delhi', label: 'Delhi' }, { location: 'Gurgaon', label: 'Gurugram' }, { location: 'Noida', label: 'Noida' },
  { location: 'Bangalore', label: 'Bengaluru' }, { location: 'Remote', label: 'Remote (India)' },
];
const JOOBLE_KEYWORDS = 'backend developer, full stack developer, node.js developer, python developer, software engineer';

export function sourceKeys(env = process.env) {
  return {
    adzuna: env.ADZUNA_APP_ID && env.ADZUNA_APP_KEY ? { id: env.ADZUNA_APP_ID, key: env.ADZUNA_APP_KEY } : null,
    jooble: env.JOOBLE_API_KEY ? { key: env.JOOBLE_API_KEY } : null,
  };
}

export function sourceNotes(env = process.env) {
  const k = sourceKeys(env);
  return {
    adzuna: k.adzuna ? { on: true, note: 'Adzuna: on (one daily pass)' } : { on: false, note: 'Add your Adzuna key to turn this on (ADZUNA_APP_ID and ADZUNA_APP_KEY in .env)' },
    jooble: k.jooble ? { on: true, note: 'Jooble: on (one daily pass)' } : { on: false, note: 'Add your Jooble key to turn this on (JOOBLE_API_KEY in .env)' },
  };
}

export function adzunaUrl({ id, key }, q) {
  const p = new URLSearchParams({ app_id: id, app_key: key, results_per_page: '50', what_or: q.what ? `${ADZUNA_WORDS} ${q.what}` : ADZUNA_WORDS, max_days_old: '30', sort_by: 'date', 'content-type': 'application/json' });
  if (q.where) p.set('where', q.where);
  if (q.what) p.set('what', q.what);
  return `${ADZUNA_BASE}?${p}`;
}

const isoOrNull = (d) => { const t = d ? new Date(d) : null; return t && !Number.isNaN(t.getTime()) ? t.toISOString() : null; };

export function parseAdzuna(json, label) {
  return (json?.results || []).filter((j) => j?.title && j?.company?.display_name && j?.redirect_url).map((j) => ({
    company: String(j.company.display_name).trim(),
    title: htmlToText(j.title).trim(),
    location: j.location?.display_name || label,
    url: j.redirect_url,
    description: htmlToText(j.description || '').slice(0, 20000),
    postedAt: isoOrNull(j.created),
    isRemote: /remote/i.test(`${j.title} ${j.location?.display_name || ''} ${label}`),
    employmentType: [j.contract_time, j.contract_type].filter(Boolean).join(' ') || null,
    source: 'adzuna',
  }));
}

export function parseJooble(json, label) {
  return (json?.jobs || []).filter((j) => j?.title && j?.company && j?.link).map((j) => ({
    company: String(j.company).trim(),
    title: htmlToText(j.title).trim(),
    location: j.location || label,
    url: j.link,
    description: htmlToText(j.snippet || '').slice(0, 20000),
    postedAt: isoOrNull(j.updated),
    isRemote: /remote/i.test(`${j.title} ${j.location || ''} ${label}`),
    employmentType: j.type || null,
    source: 'jooble',
  }));
}

// The same job listed by both APIs (or twice by one) is kept once: company + title + place.
export function dedupePosts(posts) {
  const seen = new Set();
  return posts.filter((p) => {
    const k = `${p.company.toLowerCase()}|${p.title.toLowerCase().replace(/\s+/g, ' ')}|${String(p.location || '').toLowerCase().split(',')[0].trim()}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

const safe = (name, err) => `${name}: ${String(err.message || err).replace(/https?:\/\/\S+/g, '[request]')}`;

export async function fetchAdzuna(http, keys) {
  const posts = [];
  const errors = [];
  for (const q of ADZUNA_QUERIES) {
    try { posts.push(...parseAdzuna(await http.getJson(adzunaUrl(keys, q)), q.label)); } catch (err) { errors.push(safe(`Adzuna ${q.label}`, err)); }
  }
  return { posts, errors };
}

export async function fetchJooble(http, keys) {
  const posts = [];
  const errors = [];
  for (const q of JOOBLE_QUERIES) {
    try { posts.push(...parseJooble(await http.postJson(`${JOOBLE_BASE}${encodeURIComponent(keys.key)}`, { keywords: JOOBLE_KEYWORDS, location: q.location, page: '1' }), q.label)); } catch (err) { errors.push(safe(`Jooble ${q.label}`, err)); }
  }
  return { posts, errors };
}
