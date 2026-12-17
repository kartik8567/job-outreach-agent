// Ranking, in code only (no LLM). Every candidate company gets a score and a breakdown of where it came from,
// stored on the company so the dashboard can show "Why this company". Best first:
//   stack fit (job text vs Kartik's resume skills), recency (newer post / newer round), a public contact found,
//   place (Delhi NCR and remote India above Bengaluru), early funding stage (Track B), fresher signals,
//   and contract / internship-only posts pushed down unless the title is a strong match.
import { query } from '../db/pool.js';

export const STACK_SKILLS = [
  ['Node.js', /\bnode(\.?js)?\b/i], ['Express', /\bexpress(\.?js)?\b/i], ['TypeScript', /\btypescript\b/i],
  ['JavaScript', /\bjavascript\b|\bjs\b/i], ['React', /\breact(\.?js)?\b/i], ['Next.js', /\bnext\.?js\b/i],
  ['Python', /\bpython\b/i], ['FastAPI', /\bfastapi\b/i], ['PostgreSQL', /\bpostgres(ql)?\b/i], ['Docker', /\bdocker\b/i],
  ['AWS', /\baws\b|amazon web services/i], ['GCP', /\bgcp\b|google cloud/i], ['REST APIs', /\brest(ful)?\b|\bapis?\b/i],
];
const STRONG_TITLE = /\b(back[- ]?end|full[- ]?stack|software (development )?engineer|software developer|sde\b|node(\.?js)?|python)\b/i;
const CONTRACT = /\b(contract|contractor|freelance|temporary|temp)\b/i;
const INTERN = /\b(intern|internship|trainee)\b/i;
const NCR = /\b(delhi|new delhi|ncr|gurugram|gurgaon|noida)\b/i;
const BLR = /\b(bengaluru|bangalore|blr)\b/i;
const EARLY = /\b(pre-seed|pre seed|seed|angel|pre-series a|series a|series b)\b/i;

const days = (d, now) => (d ? Math.max(0, (now - new Date(d)) / 864e5) : null);

export function stackFit(text) {
  return STACK_SKILLS.filter(([, re]) => re.test(text)).map(([n]) => n);
}

// company: { track, funding }, posts: [{ title, location, description, posted_at, match_reason }], hasContact: bool
export function scoreCompany({ company, posts = [], hasContact = false, now = new Date() }) {
  const parts = [];
  const add = (key, points, why) => { if (points) parts.push({ key, points, why }); };
  const text = posts.map((p) => `${p.title} ${p.description || ''}`).join('\n');
  const skills = stackFit(text);
  add('stack_fit', Math.min(skills.length, 6) * 5, skills.length ? `job text mentions ${skills.join(', ')}` : null);

  if (company.track === 'funded' && company.funding) {
    const age = days(company.funding.date, now);
    const pts = age == null ? 0 : age <= 14 ? 25 : age <= 30 ? 15 : age <= 60 ? 5 : 0;
    add('recency', pts, `raised ${company.funding.round || 'funding'}${company.funding.amount ? ` (${company.funding.amount})` : ''} ${age == null ? '' : `${Math.round(age)} days ago`}`.trim());
    const stage = company.funding.round || '';
    add('funding_stage', !stage ? 5 : EARLY.test(stage) ? 10 : 0, stage ? `${stage} round` : 'round not stated');
  } else {
    const newest = posts.map((p) => p.posted_at).filter(Boolean).sort().pop();
    const age = days(newest, now);
    const pts = age == null ? 5 : age <= 3 ? 25 : age <= 7 ? 20 : age <= 14 ? 15 : age <= 30 ? 5 : 0;
    add('recency', pts, age == null ? 'posting date unknown' : `newest post ${Math.round(age)} days old`);
  }

  add('contact', hasContact ? 15 : 0, 'public hiring contact found');

  const locs = posts.map((p) => p.location || '').join(' | ');
  if (company.track !== 'funded') {
    if (NCR.test(locs) || (/\bremote\b/i.test(locs) && !BLR.test(locs))) add('place', 10, NCR.test(locs) ? 'Delhi NCR' : 'remote (India)');
    else if (BLR.test(locs)) add('place', 5, 'Bengaluru');
  }
  if (posts.some((p) => /freshers/i.test(p.match_reason || ''))) add('fresher', 10, 'open to freshers / early career');

  // Contract or internship-only: pushed down, not dropped, unless a title is a strong role match.
  const fullTime = posts.some((p) => !CONTRACT.test(`${p.title} ${p.match_reason || ''}`) && !INTERN.test(p.title));
  if (posts.length && !fullTime && !posts.some((p) => STRONG_TITLE.test(p.title) && !INTERN.test(p.title))) {
    add('job_type', -15, 'contract or internship only');
  }
  const total = parts.reduce((a, p) => a + p.points, 0);
  return { total, parts };
}

// Re-scores every company that can still be picked, and stores the result.
export async function scoreCandidates(now = new Date()) {
  const { rows } = await query(
    `SELECT c.id, c.track, c.funding,
       EXISTS (SELECT 1 FROM contacts k WHERE k.company_id=c.id) AS has_contact,
       COALESCE((SELECT json_agg(json_build_object('title', j.title, 'location', j.location, 'description', left(j.description, 4000),
         'posted_at', j.posted_at, 'match_reason', j.match_reason)) FROM job_posts j WHERE j.company_id=c.id), '[]') AS posts
     FROM companies c WHERE c.stage IN ('found','researched','contact_found')`);
  for (const r of rows) {
    const s = scoreCompany({ company: r, posts: r.posts, hasContact: r.has_contact, now });
    await query('UPDATE companies SET score=$2, score_breakdown=$3 WHERE id=$1', [r.id, s.total, JSON.stringify(s)]);
  }
  return rows.length;
}
