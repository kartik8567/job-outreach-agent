// Founders, CEOs and CTOs, from public pages only: the company's own site (about / team pages), its GitHub org
// and the people in it, and job posts. An address is used only when the person published it themselves:
// on the company site, as their public GitHub email, in their GitHub profile README, or on their personal site.
// Addresses are never guessed or built from a name, and LinkedIn is never fetched.
import { providers } from '../providers/index.js';
import { emailsOf, htmlToText } from '../lib/html.js';
import { hostOf } from '../lib/domain.js';

const ROLE_WORD = '(?:[Cc]o-?[Ff]ounder|[Ff]ounder|CEO|CTO|Chief Executive Officer|Chief Technology Officer)';
const ROLE = `(${ROLE_WORD}(?:\\s*(?:&|and|,|/)\\s*${ROLE_WORD})?)`;
const NAME = "([A-Z][a-z]{1,20}(?:[ -](?:[A-Z][a-z'’]{1,20}|[A-Z]\\.)){1,2})";
const PATTERNS = [
  new RegExp(`${NAME}[ \\t]*(?:,|\\||-|–|\\(|:|\\n)\\s*(?:our\\s+|the\\s+)?${ROLE}`, 'g'), // "Riya Sharma, Co-founder & CTO", or a team card with the role on the next line
  new RegExp(`${ROLE}\\s*(?:,|:|-|–)?\\s*${NAME}`, 'g'), // "Co-founder & CEO: Riya Sharma", "CEO Riya Sharma"
];
const FOUNDED_BY = new RegExp(`[Ff]ounded (?:in \\d{4} )?by ${NAME}(?:(?:,| and) ${NAME})?(?:,? and ${NAME})?`, 'g');

// Words that start capitalised phrases but are not names.
const NOT_NAME = new Set(['Our', 'The', 'Meet', 'About', 'Team', 'Contact', 'Join', 'Read', 'Hello', 'Hi', 'With', 'From', 'Founder',
  'Founders', 'Chief', 'Head', 'Senior', 'Lead', 'We', 'Our Team', 'Former', 'Ex', 'Previously', 'Built', 'Before', 'Today', 'Talk',
  'Email', 'Write', 'Ask', 'Mr', 'Ms', 'Dr', 'Prof', 'Office', 'Product', 'Engineering', 'Leadership', 'Board', 'Advisor', 'Advisors',
  'India', 'Bengaluru', 'Bangalore', 'Delhi', 'Mumbai', 'Gurugram', 'Noida', 'Pune', 'Hyderabad', 'Chennai', 'Series', 'Seed', 'Funding', 'News']);
const NOT_NAME_WORD = /^(Inc|Labs?|Technologies|Tech|Private|Limited|Ltd|Pvt|AI|Solutions|Systems|Software|Group|Ventures|Capital|Partners|Fund|Studio|Cloud|Platform|Team|Officer|Executive|Technology|Co|Founder|CEO|CTO|Founding|Engineer|Engineering|Experience|Backed|By|Ph|PhD|Remote|Worldwide|Equity|Salary|Senior|Staff|Principal|Backend|Frontend|Stack|Developer|Hiring|University|Institute|Princeton|Stanford|Harvard|MIT|IIT)$/;

// Capitalised words that follow a name at the start of a bio line ("Anupam Shrey Architected ...").
const TRAILING_WORD = /^(Architected|Built|Builds|Leads|Led|Founded|Joined|Previously|Formerly|Former|Holds|Has|Is|Was|Brings|Spent|Scaled|Started|Runs|Ran|Heads|Headed|Worked|Works|Oversees|Drives|Comes|Earlier|Also|An|A|The)$/;

// "CEO, REV LNG" / "CTO at Acme": the role is at another company.
function worksElsewhere(rest, companyName) {
  const m = /^\s*(?:,|\bat\b|\bof\b|@)\s*([A-Z][\w&.'’-]*(?:[ ][A-Z][\w&.'’-]*){0,3})/.exec(rest);
  if (!m) return false;
  const org = m[1].toLowerCase();
  const own = String(companyName || '').toLowerCase().replace(/\.(ai|io|com|in|co)$/, '');
  return !(own && (org.includes(own) || own.includes(org.split(' ')[0])));
}

export function plausibleName(name, companyName = '') {
  const words = String(name || '').trim().split(/[ -]+/);
  if (words.length < 2 || words.length > 3) return false;
  if (NOT_NAME.has(words[0]) || words.some((w) => NOT_NAME_WORD.test(w.replace(/\.$/, '')))) return false;
  if (companyName && companyName.toLowerCase().split(/\s+/).some((w) => w.length > 2 && words.map((x) => x.toLowerCase()).includes(w))) return false;
  return true;
}

export function normRole(role) {
  const r = String(role || '').replace(/\s+/g, ' ').trim();
  const lower = r.toLowerCase();
  const parts = [];
  if (/co-?founder/.test(lower)) parts.push('Co-founder');
  else if (/founder/.test(lower)) parts.push('Founder');
  if (/\bceo\b|chief executive/.test(lower)) parts.push('CEO');
  if (/\bcto\b|chief technology/.test(lower)) parts.push('CTO');
  return parts.join(' & ') || r;
}

export const isLeaderRole = (role) => /founder|\bceo\b|\bcto\b|chief (executive|technology)/i.test(String(role || ''));

/**
 * Names with a founder / CEO / CTO role found in text. Returns [{ name, role }], de-duplicated by name.
 */
export function foundersInText(text, { companyName = '' } = {}) {
  // Line breaks are kept: a name never runs on into the next line ("Anupam Shrey\nArchitected one of ...").
  const t = String(text || '').replace(/[^\S\n]+/g, ' ');
  const out = new Map();
  const add = (name, role) => {
    let n = String(name || '').trim();
    const words = n.split(' ');
    if (words.length > 2 && TRAILING_WORD.test(words.at(-1))) n = words.slice(0, -1).join(' ');
    if (!plausibleName(n, companyName)) return;
    const key = n.toLowerCase();
    const prev = out.get(key);
    const r = normRole(role);
    if (!prev || prev.role.length < r.length) out.set(key, { name: n, role: r });
  };
  const [after, before] = PATTERNS;
  // Roles already attached to the name before them (team cards: name, role, name, role) are not read again as
  // "role, then the next name".
  const taken = [];
  for (const m of t.matchAll(after)) {
    taken.push([m.index, m.index + m[0].length]);
    // Testimonials and press quotes name people at other companies: "... loved it.” Jake Digel, CEO, REV LNG".
    if (/[”"]\s*$/.test(t.slice(Math.max(0, m.index - 4), m.index))) continue;
    if (worksElsewhere(t.slice(m.index + m[0].length, m.index + m[0].length + 80), companyName)) continue;
    add(m[1], m[2]);
  }
  for (const m of t.matchAll(before)) if (!taken.some(([a, b]) => m.index >= a && m.index < b)) add(m[2], m[1]);
  for (const m of t.matchAll(FOUNDED_BY)) for (const n of [m[1], m[2], m[3]]) if (n) add(n, 'Founder');
  return [...out.values()];
}

// The person to greet when a company inbox is used: the CEO, else a founder, else the CTO.
export function leadFounder(people) {
  const rank = (p) => (/CEO/.test(p.role) ? 0 : /founder/i.test(p.role) ? 1 : /CTO/.test(p.role) ? 2 : 3);
  return [...(people || [])].filter((p) => isLeaderRole(p.role)).sort((a, b) => rank(a) - rank(b))[0] || null;
}

const nameParts = (name) => String(name || '').toLowerCase().split(/[ -]+/).filter((w) => w.length >= 3);
// An address whose local part carries the person's first or last name (on a page they or their company published).
export function addressOf(email, name) {
  const local = String(email || '').toLowerCase().split('@')[0];
  return nameParts(name).some((w) => local.includes(w));
}

/**
 * Founders from the company's pages and job posts, then their GitHub profiles when the company's GitHub org is
 * known: public email, profile README and personal site. Every address carries the URL where it was published.
 * pages: [{ url, text, kind }], posts: [{ url, description }], researchPeople: brief.people (validated URLs).
 */
export async function findFounders({ company, pages = [], posts = [], researchPeople = [], githubOrg = null, maxGithubUsers = 4 }) {
  const people = new Map();
  const put = (p) => {
    const key = p.name.toLowerCase();
    const prev = people.get(key);
    people.set(key, { ...(prev || {}), ...p, role: prev && prev.role.length > p.role.length ? prev.role : p.role, source_url: prev?.source_url || p.source_url });
  };
  // Their own site first (about and team pages carry the most weight), then job posts and research notes.
  const ordered = [...pages].sort((a, b) => Number(/about|team|founder|leader|people/i.test(b.url)) - Number(/about|team|founder|leader|people/i.test(a.url)));
  for (const p of ordered) for (const f of foundersInText(p.text, { companyName: company.name })) put({ ...f, source_url: p.url });
  for (const j of posts) for (const f of foundersInText(htmlToText(j.description || ''), { companyName: company.name })) put({ ...f, source_url: j.url });
  for (const r of researchPeople) if (isLeaderRole(r.role) && plausibleName(r.name, company.name) && !/linkedin\.com/i.test(r.source_url || '')) put({ name: r.name, role: normRole(r.role), source_url: r.source_url });

  // Addresses on the company's own pages that belong to a named founder.
  for (const p of pages) {
    for (const email of p.emails || emailsOf(p.text || '')) {
      for (const f of people.values()) if (!f.email && addressOf(email, f.name)) Object.assign(f, { email, email_source_url: p.url, email_kind: 'company_site' });
    }
  }
  if (githubOrg) await readGithubPeople({ org: githubOrg, people, company, max: maxGithubUsers });
  return [...people.values()];
}

async function readGithubPeople({ org, people, company, max }) {
  const { http } = await providers();
  let members = [];
  try {
    members = await http.getJson(`https://api.github.com/orgs/${encodeURIComponent(org)}/public_members?per_page=${max}`);
  } catch { return; }
  for (const m of (Array.isArray(members) ? members : []).slice(0, max)) {
    let u;
    try { u = await http.getJson(`https://api.github.com/users/${encodeURIComponent(m.login)}`); } catch { continue; }
    if (!u?.login) continue;
    const profileUrl = `https://github.com/${u.login}`;
    const known = u.name ? people.get(u.name.trim().toLowerCase()) : null;
    const bioRole = /founder|\bceo\b|\bcto\b/i.test(`${u.bio || ''} ${u.company || ''}`) ? normRole(`${u.bio || ''} ${u.company || ''}`.match(new RegExp(ROLE, 'i'))?.[0] || 'Founder') : null;
    if (!known && !(bioRole && u.name && plausibleName(u.name, company.name))) continue;
    const person = known || { name: u.name.trim(), role: bioRole, source_url: profileUrl };
    person.github_login = u.login;
    if (!known) people.set(person.name.toLowerCase(), person);
    if (person.email) continue;
    // 1. The public email on their GitHub profile.
    if (u.email && /^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(u.email)) { Object.assign(person, { email: u.email.toLowerCase(), email_source_url: profileUrl, email_kind: 'founder_github' }); continue; }
    // 2. An address written in their profile README (github.com/<login>/<login>).
    try {
      const readme = await http.getJson(`https://api.github.com/repos/${encodeURIComponent(u.login)}/${encodeURIComponent(u.login)}/readme`);
      const text = readme?.content ? Buffer.from(readme.content, 'base64').toString('utf8') : '';
      const found = emailsOf(text).find((e) => !/noreply/i.test(e));
      if (found) { Object.assign(person, { email: found, email_source_url: `${profileUrl}/${u.login}`, email_kind: 'founder_readme' }); continue; }
    } catch { /* no profile README */ }
    // 3. Their personal site, when the GitHub profile links one (never LinkedIn).
    const blog = u.blog && /^https?:\/\//i.test(u.blog) ? u.blog : u.blog ? `https://${u.blog}` : null;
    if (blog && !/(^|\.)linkedin\.com$/i.test(hostOf(blog) || '')) {
      try {
        const res = await http.getPage(blog);
        if (res.status === 200 && !res.blocked) {
          const found = emailsOf(res.body).find((e) => addressOf(e, person.name));
          if (found) Object.assign(person, { email: found, email_source_url: blog, email_kind: 'founder_site' });
        }
      } catch { /* site not readable */ }
    }
  }
}
