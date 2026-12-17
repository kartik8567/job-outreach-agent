// Domain normalisation: the dedupe key for companies.
const MULTI_PART_TLDS = new Set(['co.in', 'org.in', 'net.in', 'firm.in', 'gen.in', 'ind.in', 'co.uk', 'com.au', 'co.jp', 'com.sg', 'com.br']);

// Hosts that are platforms, not company domains.
export const PLATFORM_HOSTS = [
  'greenhouse.io', 'lever.co', 'ashbyhq.com', 'linkedin.com', 'github.com', 'news.ycombinator.com',
  'ycombinator.com', 'wellfound.com', 'angel.co', 'naukri.com', 'indeed.com', 'glassdoor.com', 'google.com',
  'workable.com', 'notion.site', 'notion.so', 'docs.google.com', 'forms.gle', 'medium.com', 'twitter.com', 'x.com',
  'instahyre.com', 'cutshort.io', 'internshala.com', 'foundit.in', 'hirist.tech', 'keka.com', 'zohorecruit.com',
  'zohorecruit.in', 'freshteam.com', 'smartrecruiters.com', 'workday.com', 'myworkdayjobs.com', 'recruitee.com',
  'breezy.hr', 'bamboohr.com', 'jobs.ashbyhq.com', 'hn.algolia.com',
];

export function hostOf(url) {
  try {
    const u = new URL(/^https?:\/\//i.test(url) ? url : `https://${url}`);
    return u.hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return null;
  }
}

export function normalizeDomain(input) {
  const host = hostOf(String(input || '').trim());
  if (!host || !host.includes('.')) return null;
  const parts = host.split('.');
  const lastTwo = parts.slice(-2).join('.');
  if (MULTI_PART_TLDS.has(lastTwo) && parts.length >= 3) return parts.slice(-3).join('.');
  return lastTwo;
}

export function isPlatformHost(urlOrHost) {
  const d = normalizeDomain(urlOrHost);
  if (!d) return true;
  return PLATFORM_HOSTS.some((p) => normalizeDomain(p) === d);
}

export function sameDomain(a, b) {
  const x = normalizeDomain(a);
  return !!x && x === normalizeDomain(b);
}

export function emailDomain(email) {
  const m = String(email || '').toLowerCase().match(/@([a-z0-9.-]+)$/);
  return m ? normalizeDomain(m[1]) : null;
}
