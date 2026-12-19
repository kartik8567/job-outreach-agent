// Track A: job-alert emails the job portals send to Kartik's Gmail (read-only; gmail.readonly scope).
// Only messages from the alert senders below are read, and only messages newer than 3 days. Each message is
// parsed once (alert_messages keeps the ids). Nothing in Gmail is modified, labelled, archived or deleted.
// Links in alerts are tracking/redirect links: they are kept only as the "Apply link" for Kartik and are
// never fetched (and linkedin.com is never fetched at all).
import { htmlToText, decodeEntities } from '../lib/html.js';
import { isJunkCompanyName } from '../lib/names.js';

// Sender patterns (From: header). Gmail's from: operator matches an address or a domain.
//   LinkedIn: jobalerts-noreply@linkedin.com (saved-search alerts), jobs-noreply@linkedin.com (recommendations)
//   Naukri: jobalert@naukri.com / info@naukri.com and other @naukri.com senders
//   Internshala: student@internshala.com and other @internshala.com senders
//   Wellfound (AngelList Talent): @wellfound.com, older alerts from @angel.co
//   Instahyre: @instahyre.com   Cutshort: @cutshort.io   Indeed: alert@indeed.com, @indeedmail.com
export const ALERT_PLATFORMS = {
  linkedin: { label: 'LinkedIn', senders: ['jobalerts-noreply@linkedin.com', 'jobs-noreply@linkedin.com'], job: /linkedin\.com\/(comm\/)?jobs\/view\/\d+/i },
  naukri: { label: 'Naukri', senders: ['naukri.com'], job: /naukri\.com\/(job-listings-|.*jobid=|.*\/job\/)/i },
  internshala: { label: 'Internshala', senders: ['internshala.com'], job: /internshala\.com\/(job|jobs|internship)\/detail\//i },
  wellfound: { label: 'Wellfound', senders: ['wellfound.com', 'angel.co'], job: /(wellfound\.com|angel\.co)\/(jobs\/\d+|company\/[^/]+\/jobs\/\d+)/i },
  instahyre: { label: 'Instahyre', senders: ['instahyre.com'], job: /instahyre\.com\/job-\d+/i },
  cutshort: { label: 'Cutshort', senders: ['cutshort.io'], job: /cutshort\.io\/job\//i },
  indeed: { label: 'Indeed', senders: ['indeed.com', 'indeedmail.com'], job: /indeed\.(com|co\.in)\/(rc\/clk|viewjob|pagead\/clk)\?|[?&]jk=[0-9a-f]+/i },
};

export const ALERTS_HELP = [
  'Create job alerts on each portal for: Backend Developer, Full Stack Developer, Node.js Developer, Python Developer, Software Engineer.',
  'Locations: Delhi NCR (Delhi, Gurugram, Noida) and Remote. Experience: 0 to 1 years (fresher / entry level).',
  'Send them to kartik.kuhar.dev@gmail.com, the Gmail account connected on this page. The agent reads only these alert emails, never changes them.',
];

export function platformOf(from = '') {
  const f = String(from).toLowerCase();
  for (const [key, p] of Object.entries(ALERT_PLATFORMS)) if (p.senders.some((s) => f.includes(s))) return key;
  return null;
}

export function gmailQuery(platforms = Object.keys(ALERT_PLATFORMS), days = 3) {
  const senders = platforms.flatMap((k) => ALERT_PLATFORMS[k]?.senders || []);
  return `newer_than:${days}d from:(${senders.join(' OR ')})`;
}

const CITY = /\b(remote|india|delhi|new delhi|ncr|gurugram|gurgaon|noida|bengaluru|bangalore|mumbai|pune|hyderabad|chennai|kolkata|ahmedabad|work from home|wfh|hybrid|on-?site)\b/i;
const AGO = /\b(\d+)\s*(minute|hour|day|week|month)s?\s+ago\b/i;
const POSTED = /\b(\d+)\s*(minute|hour|day|week|month)s?\s+ago\b|\bjust (now|posted)\b|\btoday\b|\byesterday\b|\bposted\b/i;
const NOISE = /^(view jobs?|apply( now)?|see (all )?jobs?|easy apply|actively recruiting|promoted|new|be an early applicant|\d+ applicants?|\d+ connections?|\d+ (school|company) alumni.*|save|share|unsubscribe|manage alerts?|edit (job )?alert|view all|see more|more jobs?)$/i;
const EXP = /\b\d+\s*(-|to|–)\s*\d+\s*(yrs?|years?)\b|\bfresher\b/i;

function postedAt(text, received) {
  const m = AGO.exec(text || '') || POSTED.exec(text || '');
  if (!m) return null;
  const base = new Date(received || Date.now());
  if (/yesterday/i.test(m[0])) return new Date(base - 864e5).toISOString();
  if (!m[1] || !m[2]) return base.toISOString();
  const mult = { minute: 6e4, hour: 36e5, day: 864e5, week: 7 * 864e5, month: 30 * 864e5 }[m[2].toLowerCase()];
  return new Date(base - Number(m[1]) * mult).toISOString();
}

// Splits "Acme Labs · Gurugram, Haryana, India (On-site)" or "Acme Labs | Noida" into parts.
const splitLine = (l) => l.split(/\s+[·•|]\s+|\s+-\s+/).map((x) => x.trim()).filter(Boolean);

// Code parser. Each job link starts a block; the title is the link text (or the line before a generic
// "View job" link); the next lines give company, location, experience and "posted n days ago".
export function parseAlertHtml(html, { platform, received = null } = {}) {
  const p = ALERT_PLATFORMS[platform];
  if (!p) return [];
  const src = String(html || '');
  const anchors = [...src.matchAll(/<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)]
    .map((m) => ({ href: decodeEntities(m[1]), text: htmlToText(m[2]).replace(/\s+/g, ' ').trim(), start: m.index, end: m.index + m[0].length }))
    .filter((a) => p.job.test(a.href));
  const jobs = [];
  const seen = new Set();
  for (let i = 0; i < anchors.length; i++) {
    const a = anchors[i];
    // Several anchors (logo, title, button) often point at the same job: use the first with real text.
    const key = a.href.replace(/[?#].*$/, '');
    if (seen.has(key)) continue;
    const sameJob = anchors.filter((x) => x.href.replace(/[?#].*$/, '') === key);
    const titled = sameJob.find((x) => x.text && !NOISE.test(x.text) && x.text.length <= 120);
    const before = htmlToText(src.slice(Math.max(0, a.start - 600), a.start)).split('\n').map((l) => l.trim()).filter(Boolean);
    const title = titled?.text || before.pop();
    if (!title || NOISE.test(title)) continue;
    seen.add(key);
    const last = sameJob[sameJob.length - 1];
    const nextOther = anchors.find((x, j) => j > i && x.href.replace(/[?#].*$/, '') !== key);
    const after = htmlToText(src.slice((titled || last).end, nextOther ? nextOther.start : (titled || last).end + 1500))
      .split('\n').map((l) => l.trim()).filter((l) => l && !NOISE.test(l) && l !== title);
    const parts = after.slice(0, 5).flatMap(splitLine);
    const company = parts.find((x) => !CITY.test(x) && !POSTED.test(x) && !EXP.test(x) && !/[₹$]|lpa|salary/i.test(x) && x.length <= 80 && !isJunkCompanyName(x)) || null;
    const location = parts.filter((x) => CITY.test(x)).join(', ') || null;
    if (!company) continue;
    jobs.push({ title, company, location: location || '', url: a.href, postedAt: postedAt(after.slice(0, 6).join(' '), received), description: after.slice(0, 6).join('. '), source: `alert:${platform}` });
  }
  return jobs;
}
