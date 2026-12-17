// Domain normalisation: the dedupe key for companies.
const MULTI_PART_TLDS = new Set(['co.in', 'org.in', 'net.in', 'firm.in', 'gen.in', 'ind.in', 'co.uk', 'com.au', 'co.jp', 'com.sg', 'com.br']);

// Hosts that are job boards, aggregators, ATS vendors or other platforms: never a hiring company's domain.
export const PLATFORM_HOSTS = [
  // aggregators and job boards seen in Indian search results
  'weekday.works', 'hirastra.com', 'careersat.tech', 'iimjobs.com', 'unstop.com', 'apna.co', 'shine.com',
  'timesjobs.com', 'monsterindia.com', 'foundit.com', 'freshersworld.com', 'freshersnow.com', 'fresherslive.com',
  'jobsforher.com', 'herkey.com', 'hirect.in', 'workindia.in', 'qureos.com', 'jooble.org', 'talent.com', 'simplyhired.com',
  'ziprecruiter.com', 'remoteok.com', 'weworkremotely.com', 'remotive.com', 'himalayas.app', 'builtin.com', 'otta.com',
  'welcometothejungle.com', 'ycombinator.com', 'workatastartup.com', 'turing.com', 'uplers.com', 'toptal.com', 'crossover.com',
  'jobgether.com', 'jobleads.com', 'adzuna.in', 'adzuna.com', 'careerjet.co.in', 'jora.com', 'whatjobs.com', 'glassdoor.co.in',
  'indeed.co.in', 'in.indeed.com', 'naukri.com', 'instahyre.com', 'cutshort.io', 'wellfound.com', 'angel.co', 'hirist.com',
  'internshala.com', 'foundit.in', 'hirist.tech', 'updazz.com', 'jobaaj.com', 'placementindia.com', 'expertia.ai', 'superset.com',
  'kekahire.com', 'darwinbox.in', 'workable.com', 'jobvite.com', 'icims.com', 'taleo.net',
  'successfactors.com', 'oraclecloud.com', 'teamtailor.com', 'personio.de', 'personio.com',
  'pinpointhq.com', 'jazzhr.com', 'applytojob.com', 'trakstar.com', 'hire.trakstar.com',
  'linkedin.cn', 'lnkd.in', 'facebook.com', 'instagram.com', 'youtube.com', 'reddit.com', 'quora.com', 'wikipedia.org',
  'crunchbase.com', 'tracxn.com', 'ambitionbox.com', 'zaubacorp.com', 'tofler.in',
  // ATS hosts and general platforms

  'greenhouse.io', 'lever.co', 'ashbyhq.com', 'linkedin.com', 'github.com', 'news.ycombinator.com',
  'ycombinator.com', 'wellfound.com', 'angel.co', 'naukri.com', 'indeed.com', 'glassdoor.com', 'google.com',
  'workable.com', 'notion.site', 'notion.so', 'docs.google.com', 'forms.gle', 'medium.com', 'twitter.com', 'x.com',
  'instahyre.com', 'cutshort.io', 'internshala.com', 'foundit.in', 'hirist.tech', 'keka.com', 'zohorecruit.com',
  'zohorecruit.in', 'freshteam.com', 'smartrecruiters.com', 'workday.com', 'myworkdayjobs.com', 'recruitee.com',
  'breezy.hr', 'bamboohr.com', 'jobs.ashbyhq.com', 'hn.algolia.com',
  // news sites the funding feeds come from (never a startup's own domain)
  'inc42.com', 'yourstory.com', 'techcrunch.com', 'entrackr.com', 'news.google.com', 'economictimes.indiatimes.com',
  'indiatimes.com', 'livemint.com', 'moneycontrol.com', 'business-standard.com', 'vccircle.com', 'thehindubusinessline.com',
  'ascendants.in', 'bwdisrupt.com', 'businessworld.in', 'analyticsindiamag.com', 'indianstartuptimes.com', 'tice.news',
  'smartrecruiters.com', 'apply.workable.com',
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
