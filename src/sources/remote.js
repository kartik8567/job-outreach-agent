// Free remote-job APIs (no key). Only posts open to candidates in India are kept.
//   Remotive: https://remotive.com/api/remote-jobs?category=software-dev  (asks for a link back; we store the post URL)
//   Remote OK: https://remoteok.com/api  (first element is their terms; asks for attribution, which the source field gives)
import { htmlToText } from '../lib/html.js';

export const REMOTIVE_URL = 'https://remotive.com/api/remote-jobs?category=software-dev&limit=150';
export const REMOTEOK_URL = 'https://remoteok.com/api';

// "Worldwide", "Anywhere", "India", "APAC", "Asia" qualify; "USA only", "Europe" etc. do not.
export function openToIndia(location) {
  const l = String(location || '').trim();
  if (!l) return true;
  if (/\bindia\b/i.test(l)) return true;
  return /\b(worldwide|anywhere|global|apac|asia)\b/i.test(l) && !/\bonly\b/i.test(l);
}

export function parseRemotive(json) {
  return (json.jobs || [])
    .filter((j) => openToIndia(j.candidate_required_location))
    .map((j) => ({
      company: j.company_name,
      title: j.title,
      location: `Remote (${j.candidate_required_location || 'Worldwide'})`,
      url: j.url,
      description: htmlToText(j.description || '').slice(0, 20000),
      postedAt: j.publication_date ? `${j.publication_date}${/Z|[+-]\d\d:?\d\d$/.test(j.publication_date) ? '' : 'Z'}` : null,
      isRemote: true,
      employmentType: j.job_type || null,
      source: 'remotive',
    }));
}

export function parseRemoteOk(json) {
  return (Array.isArray(json) ? json : [])
    .filter((j) => j && j.id && j.position && openToIndia(j.location))
    .map((j) => ({
      company: j.company,
      title: j.position,
      location: `Remote (${j.location || 'Worldwide'})`,
      url: j.url || j.apply_url,
      description: htmlToText(j.description || '').slice(0, 20000),
      postedAt: j.date || (j.epoch ? new Date(j.epoch * 1000).toISOString() : null),
      isRemote: true,
      employmentType: null,
      source: 'remoteok',
    }));
}

export async function fetchRemotePosts(http) {
  const out = [];
  const errors = [];
  for (const [name, url, parse] of [['Remotive', REMOTIVE_URL, parseRemotive], ['Remote OK', REMOTEOK_URL, parseRemoteOk]]) {
    try { out.push(...parse(await http.getJson(url))); } catch (err) { errors.push(`${name}: ${err.message}`); }
  }
  return { posts: out, errors };
}
