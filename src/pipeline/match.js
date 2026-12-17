// Decides whether a job post fits Kartik: role, seniority and location. Returns a human-readable reason.
import { htmlToText } from '../lib/html.js';

const ROLE_RE = /\b(back[- ]?end|full[- ]?stack|software (development )?engineer|software developer|sde\b|sde[- ]?(1|i)\b|swe\b|node(\.?js)?|python|platform engineer|api engineer|web developer|developer|engineer,? (backend|platform|product|full))/i;
const NOT_ROLE_RE = /\b(sales|marketing|designer|design|recruit|talent|account(ant|ing)?|finance|legal|hr\b|support engineer|customer|qa\b|test(ing)? engineer|sdet|android|ios|mobile|data scientist|data analyst|analyst|security|devops|sre\b|site reliability|embedded|firmware|hardware|manager|consultant|writer|content|operations|ops\b|business)\b/i;
const SENIOR_RE = /\b(senior|sr\.?|lead|staff|principal|director|head|architect|vp|chief|manager|ii|iii|iv|sde[- ]?(2|3|ii|iii)|l[4-9])\b/i;
const FRESHER_RE = /\b(fresher|freshers|new grad|graduate|entry[- ]level|junior|jr\.?|associate|0\s*(-|to|–)\s*[12]\s*(\+\s*)?years?|0\s*(-|to|–)\s*2|1\s*(-|to|–)\s*2\s*years?|intern(ship)?|campus|trainee|early career|sde[- ]?(1|i))\b/i;

const LOCATION_ALIASES = {
  gurugram: /\b(gurugram|gurgaon)\b/i,
  noida: /\bnoida\b/i,
  delhi: /\b(new delhi|delhi|ncr)\b/i,
  bengaluru: /\b(bengaluru|bangalore|blr)\b/i,
  'remote (india)': /\bremote\b/i,
};

function locationMatch(loc, locations, { isRemote = false, country = null } = {}) {
  const text = String(loc || '');
  for (const l of locations) {
    const key = l.toLowerCase();
    const re = LOCATION_ALIASES[key] || new RegExp(`\\b${key.replace(/[^a-z ]/g, '')}\\b`, 'i');
    if (key.startsWith('remote')) {
      const remote = isRemote || /\bremote\b|work from home|wfh|anywhere/i.test(text);
      const india = /\bindia\b|\bIN\b|\bapac\b|\basia\b|anywhere|worldwide|global/i.test(text) || country === 'IN' || country === 'India';
      const otherCountry = /\b(us|usa|united states|uk|europe|eu|canada|germany|emea|latam|americas)\b/i.test(text) && !/\bindia\b/i.test(text);
      // Remote counts only when India is allowed: India/APAC/Asia/worldwide is named, or nothing but "remote" is
      // written. "Remote - Colombia" or "Remote, United Kingdom" means remote within that country.
      const bare = !text.replace(/\b(remote|fully remote|100% remote|work from home|wfh|hybrid|anywhere)\b|[^a-z]/gi, '').trim();
      if (remote && !otherCountry && (india || bare)) return `remote (${text || 'India'})`;
      continue;
    }
    if (re.test(text)) return text;
  }
  // Many Indian startups list just "India" (often Bengaluru, sometimes hybrid). Keep these, clearly labelled,
  // so Kartik can check the city on the post before sending.
  if (/^[\s,]*india[\s,]*(india)?[\s,]*$/i.test(text) || (!text.trim() && (country === 'IN' || country === 'India'))) return 'India (city not stated, check the post)';
  return null;
}

// Years of experience asked for, e.g. "3+ years", "2-4 years". Returns the minimum, or null.
export function minYears(text) {
  const t = String(text || '');
  const m = t.match(/(\d{1,2})\s*(\+|plus)?\s*(?:-|to|–)?\s*(\d{1,2})?\s*\+?\s*(?:years|yrs)/i);
  return m ? Number(m[1]) : null;
}

export function matchJob({ title, location, description, isRemote, country }, settings) {
  const t = String(title || '').trim();
  if (!t) return { ok: false, reason: 'no title' };
  if (!ROLE_RE.test(t)) return { ok: false, reason: 'not a backend/full-stack/SWE title' };
  if (NOT_ROLE_RE.test(t)) return { ok: false, reason: 'different function' };
  if (SENIOR_RE.test(t)) return { ok: false, reason: 'senior title' };
  const loc = locationMatch(location, settings.locations, { isRemote, country });
  if (!loc) return { ok: false, reason: `location not in target list (${location || 'unknown'})` };
  const desc = htmlToText(description || '').slice(0, 20000);
  const years = minYears(desc);
  if (years != null && years >= 3) return { ok: false, reason: `asks for ${years}+ years` };
  const fresher = FRESHER_RE.test(`${t} ${desc}`);
  const role = (t.match(ROLE_RE) || [])[0];
  const parts = [`title "${t}" matches ${role.toLowerCase()}`, `location ${loc}`];
  if (fresher) parts.push('open to freshers / early career');
  else if (years != null) parts.push(`asks for ${years}+ years`);
  else parts.push('no seniority requirement stated');
  return { ok: true, reason: parts.join('; '), fresher };
}

// Freshness: posts older than maxDays are dropped; posts without a date are kept (ranked lower).
export const MAX_POST_AGE_DAYS = 30;
export function postAgeDays(postedAt, now = new Date()) {
  if (!postedAt) return null;
  const d = new Date(postedAt);
  return Number.isNaN(d.getTime()) ? null : (now - d) / 864e5;
}
export function isFresh(postedAt, { now = new Date(), maxDays = MAX_POST_AGE_DAYS } = {}) {
  const age = postAgeDays(postedAt, now);
  return age == null || age <= maxDays;
}
