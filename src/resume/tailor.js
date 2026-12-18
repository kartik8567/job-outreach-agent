// Truthful resume tailoring. Deterministic: the same job always gives the same resume.
// Allowed: reorder skill groups and the skills inside a group, choose and order projects, reorder bullets
// inside a job, and open the summary with a role title from a fixed set. Never: new text of any kind.
import { renderResume, resumeText } from './base.js';

// Role titles the summary may open with. Each must be truthful for the base resume (full-stack work in
// Node.js and Python, backend APIs). Chosen from the job title only.
export const ROLE_TEMPLATES = [
  { re: /full[\s-]?stack/i, role: 'Full-stack developer' },
  { re: /\bpython\b/i, role: 'Python developer' },
  { re: /\bnode(\.?js)?\b/i, role: 'Node.js developer' },
  { re: /back[\s-]?end|\bapi\b|platform/i, role: 'Backend developer' },
  { re: /\bsde\b|software (development )?engineer|software developer|\bswe\b|developer|engineer/i, role: 'Software engineer' },
];
// The base summary must open with "<Role> who ..." for the role swap to apply; otherwise it is left as is.
const SUMMARY_OPENING = /^(Full-stack developer|Backend developer|Software engineer|Python developer|Node\.js developer)(\s+who\b)/;

export function roleFor(jobTitle) {
  return ROLE_TEMPLATES.find((t) => t.re.test(String(jobTitle || '')))?.role || null;
}

export function summaryFor(baseSummary, role) {
  if (!role || !SUMMARY_OPENING.test(baseSummary)) return baseSummary;
  return baseSummary.replace(SUMMARY_OPENING, `${role}$2`);
}

// Other spellings a job post may use for a skill on the resume.
const ALIASES = {
  'node.js': ['node', 'nodejs', 'node js'], postgresql: ['postgres', 'psql'], javascript: ['js', 'es6'],
  typescript: ['ts'], react: ['reactjs', 'react.js'], 'next.js': ['nextjs'], 'rest apis': ['rest', 'restful', 'rest api'],
  mongodb: ['mongo'], 'google cloud': ['gcp'], kubernetes: ['k8s'], 'github actions ci/cd': ['ci/cd', 'cicd', 'github actions'],
  'data structures and algorithms': ['dsa', 'data structures', 'algorithms'], 'claude and openai apis': ['llm', 'llms', 'openai', 'claude', 'genai', 'generative ai'],
  rag: ['retrieval-augmented', 'retrieval augmented'], 'vector search': ['vector database', 'embeddings', 'pgvector'],
  'ai agents and tool calling': ['ai agents', 'agents', 'tool calling', 'function calling'],
  'background jobs and queues': ['queues', 'queue', 'background jobs', 'job queue', 'kafka', 'rabbitmq'],
  'redis caching': ['redis', 'caching', 'cache'], 'jwt/oauth/otp authentication': ['jwt', 'oauth', 'authentication', 'auth'],
  'schema design': ['data modeling', 'data modelling', 'schema'], 'system design': ['distributed systems', 'scalable systems', 'scalability'],
  'tailwind css': ['tailwind'], 'progressive web apps': ['pwa'], 'agile/scrum': ['agile', 'scrum'], oop: ['object oriented', 'object-oriented'],
  dbms: ['database management'], 'computer networks': ['networking'], 'operating systems': ['os concepts'],
  'aws (ec2, s3, ecs, rds, lambda)': ['aws', 'ec2', 's3', 'ecs', 'rds', 'lambda', 'amazon web services'],
};

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const phraseRe = (p) => new RegExp(`(^|[^a-z0-9+#])${escapeRe(p)}(?=$|[^a-z0-9+#])`, 'gi');

// All the ways a skill can appear in a job post.
export function keysFor(skill) {
  const t = skill.toLowerCase().trim();
  const main = t.replace(/\s*\(.*\)\s*$/, '').trim();
  const keys = new Set([t, main, ...(ALIASES[t] || []), ...(ALIASES[main] || [])]);
  return [...keys].filter((k) => k.length >= 2);
}

function countIn(haystack, keys) {
  let n = 0;
  for (const k of keys) n += (haystack.match(phraseRe(k)) || []).length;
  return n;
}

// Scores every skill on the resume against the job text (+ the research brief's stack, weighted higher).
export function scoreSkills(base, { jobText = '', stack = [] }) {
  const job = ` ${String(jobText).toLowerCase()} `;
  const st = ` ${stack.map((s) => String(s).toLowerCase()).join(' , ')} `;
  const scores = new Map();
  for (const g of base.skills) {
    for (const it of g.items) {
      const keys = keysFor(it.text);
      const s = Math.min(3, countIn(job, keys)) + (countIn(st, keys) ? 2 : 0);
      scores.set(it.id, s);
    }
  }
  return scores;
}

// How strongly a piece of resume text relates to the job: the scores of the matched skills it mentions.
function textScore(t, base, scores) {
  const s = ` ${t.toLowerCase()} `;
  let total = 0;
  for (const g of base.skills) for (const it of g.items) {
    const sc = scores.get(it.id);
    if (sc > 0 && countIn(s, keysFor(it.text))) total += sc;
  }
  return total;
}

// ---------------------------------------------------------------- the startup's field
// Detected from the research brief (what they build, who for, recent work, stack) and the job title. Each field
// moves the matching skills, bullets and projects forward. Order and selection only: the text never changes.
export const FIELDS = [
  {
    key: 'ai', label: 'an AI / LLM startup',
    re: /\b(ai|genai|generative|llms?|gpt|chatbots?|copilots?|agents?|agentic|rag|machine learning|ml|nlp|embeddings?|vector|voice ai|computer vision|speech)\b/gi,
    skills: ['claude and openai apis', 'rag', 'vector search', 'ai agents and tool calling', 'prompt engineering', 'python'],
    work: /\b(rag|retrieval|chatbot|claude|llm|embeddings|knowledge base|ai)\b/i,
    first: 'the RAG chatbot and LLM skills',
  },
  {
    key: 'fintech', label: 'a fintech / payments startup',
    re: /\b(fintech|payments?|upi|lending|loans?|credit|banking|neo-?bank|invoices?|invoicing|reconcil\w*|wallets?|insurance|insurtech|accounting|ledgers?|billing|checkout|razorpay|stripe|treasury|payouts?)\b/gi,
    skills: ['webhooks', 'background jobs and queues', 'postgresql', 'transactions', 'schema design', 'rest apis', 'razorpay'],
    work: /\b(payment|razorpay|checkout|pipeline|duplicates?|de-?dup\w*|webhooks?|records|transactions?)\b/i,
    first: 'payments and data pipeline work',
  },
  {
    key: 'devtools', label: 'a developer tools / infrastructure startup',
    re: /\b(developer (?:tools?|platform|experience|workflows?)|for (?:developers|engineers|engineering teams)|devtools?|sdks?|api (?:platform|gateway|management)|infrastructure|infra|devops|ci\/cd|observability|monitoring|kubernetes|deploy(?:s|ments?)?|open[- ]source|platform engineering|databases?|backend as a service|serverless|cli)\b/gi,
    skills: ['docker', 'github actions ci/cd', 'kubernetes', 'aws (ec2, s3, ecs, rds, lambda)', 'node.js', 'rest apis', 'background jobs and queues', 'microservices', 'nginx', 'linux'],
    work: /\b(docker|ci|github actions|worker|ecs|rds|backend|express api|migrations|queue)\b/i,
    first: 'Docker, CI and backend work',
  },
];

// The field with the most matches in the startup's own description (at least 2), or null.
export function detectField(text) {
  const t = String(text || '');
  let best = null;
  for (const f of FIELDS) {
    const n = (t.match(f.re) || []).length;
    if (n >= 2 && (!best || n > best.n)) best = { field: f, n };
  }
  return best?.field || null;
}

// Text that says what the startup does, from the stored research brief.
export function fieldText(brief = {}) {
  return [brief.what_they_build?.text, brief.who_for?.text, ...(brief.recent || []).map((r) => r.text),
    ...(brief.tech_stack || []).map((t) => t.name)].filter(Boolean).join('\n');
}

const byScoreStable = (arr, score) => arr.map((x, i) => ({ x, i, s: score(x) })).sort((a, b) => (b.s - a.s) || (a.i - b.i)).map((o) => o.x);

export const MAX_PROJECTS = 4;
export const MIN_PROJECTS = 3;

/**
 * tailorResume(base, { jobTitle, jobText, stack }) -> { resume, changes, role, scores }
 * The output uses only objects copied from `base` (same ids, same text).
 */
export function tailorResume(base, { jobTitle = '', jobText = '', stack = [], about = '' } = {}) {
  const text = `${jobTitle}\n${jobText}`;
  const scores = scoreSkills(base, { jobText: text, stack });
  // The startup's field (from the research brief) adds weight to its core skills and related work.
  const field = detectField(about || '');
  if (field) {
    for (const g of base.skills) for (const it of g.items) {
      if (keysFor(it.text).some((k) => field.skills.includes(k))) scores.set(it.id, scores.get(it.id) + 3);
    }
  }
  const workBoost = (t, n) => (field && field.work.test(t) ? n : 0);
  const groupScore = (g) => g.items.reduce((a, it) => a + scores.get(it.id), 0);
  const changes = [];

  // Summary: role title from the fixed set.
  const role = roleFor(jobTitle);
  const summary = summaryFor(base.summary, role);
  if (summary !== base.summary) changes.push({ kind: 'summary', text: `Summary opens with "${role}" (base: "${base.summary.match(SUMMARY_OPENING)?.[1]}")` });

  // Skills: groups with matches first; matched skills first inside each group.
  const skills = byScoreStable(base.skills, groupScore).map((g) => ({ ...g, items: byScoreStable(g.items, (it) => scores.get(it.id)) }));
  const groupMoves = skills.map((g) => g.label).join(', ');
  if (groupMoves !== base.skills.map((g) => g.label).join(', ')) changes.push({ kind: 'skills', text: `Skill groups reordered: ${groupMoves}` });
  for (const g of skills) {
    const baseG = base.skills.find((b) => b.id === g.id);
    const moved = g.items.filter((it, i) => baseG.items[i].id !== it.id && scores.get(it.id) > 0).map((it) => it.text);
    if (moved.length) changes.push({ kind: 'skills', text: `${g.label}: ${moved.slice(0, 5).join(', ')} moved to the front` });
  }

  // Experience: jobs stay in date order; bullets inside each job are reordered by relevance.
  const experience = base.experience.map((e) => {
    const bullets = byScoreStable(e.bullets, (b) => textScore(b.text, base, scores) + workBoost(b.text, 3));
    if (bullets[0].id !== e.bullets[0].id) changes.push({ kind: 'experience', text: `${e.org}: "${bullets[0].text.slice(0, 70)}..." moved to the top` });
    return { ...e, bullets };
  });

  // Projects: the most relevant MIN..MAX projects, most relevant first.
  const projectText = (p) => `${p.name} ${p.stack} ${p.bullets.map((b) => b.text).join(' ')}`;
  const ranked = byScoreStable(base.projects, (p) => textScore(projectText(p), base, scores) + workBoost(projectText(p), 6));
  const keep = Math.max(MIN_PROJECTS, Math.min(MAX_PROJECTS, base.projects.length));
  const projects = ranked.slice(0, keep);
  const left = base.projects.filter((p) => !projects.includes(p)).map((p) => p.name);
  if (projects.map((p) => p.id).join() !== base.projects.slice(0, keep).map((p) => p.id).join() || left.length) {
    changes.push({ kind: 'projects', text: `Projects shown: ${projects.map((p) => p.name).join('; ')}${left.length ? `. Left out: ${left.join('; ')}` : ''}` });
  }

  const resume = { ...base, summary, skills, experience, projects };
  const why = field
    ? `Looks like ${field.label}, so ${field.first} come first: ${projects.slice(0, 2).map((p) => p.name).join(' and ')}.`
    : (jobTitle ? `Ordered by the job post: ${projects.slice(0, 2).map((p) => p.name).join(' and ')} match it best.` : 'No clear field: your strongest backend projects first.');
  return { resume, changes, role, field: field?.key || null, why, matched: [...scores].filter(([, s]) => s > 0).length };
}

// ---------------------------------------------------------------- validation
/**
 * Fails if the tailored resume contains anything that is not in the base resume, apart from the
 * summary's role title (from ROLE_TEMPLATES). Checks the structure item by item, then the rendered text
 * word by word.
 */
export function validateTailored(base, t) {
  const errors = [];
  const same = (a, b, what) => { if (a !== b) errors.push(`${what} changed`); };
  same(t.name, base.name, 'name');
  same(t.contactHtml, base.contactHtml, 'contact block');
  same(t.style, base.style, 'styling');
  same(JSON.stringify(t.tail), JSON.stringify(base.tail), 'education/achievements');

  // Summary: identical, or the base with only the opening role swapped for an allowed title.
  const allowedSummaries = new Set([base.summary, ...ROLE_TEMPLATES.map((r) => summaryFor(base.summary, r.role))]);
  if (!allowedSummaries.has(t.summary)) errors.push('summary is not the base summary or an allowed role template');

  // Skills: every group and item exists in the base, under the same group, with the same text; nothing duplicated.
  const seen = new Set();
  for (const g of t.skills || []) {
    const bg = base.skills.find((b) => b.id === g.id);
    if (!bg || bg.label !== g.label) { errors.push(`unknown skill group "${g.label}"`); continue; }
    for (const it of g.items || []) {
      const bi = bg.items.find((b) => b.id === it.id);
      if (!bi || bi.text !== it.text) errors.push(`skill not in the base resume: "${it.text}"`);
      if (seen.has(it.id)) errors.push(`skill repeated: "${it.text}"`);
      seen.add(it.id);
    }
  }

  // Experience: same jobs, same order, same header lines; bullets only from that job, unchanged.
  if ((t.experience || []).length !== base.experience.length) errors.push('experience entries added or removed');
  for (const [i, e] of (t.experience || []).entries()) {
    const be = base.experience[i];
    if (!be || be.id !== e.id || be.org !== e.org || be.dates !== e.dates || be.role !== e.role) { errors.push(`experience entry ${i + 1} changed`); continue; }
    const ids = new Set();
    for (const b of e.bullets || []) {
      const bb = be.bullets.find((x) => x.id === b.id);
      if (!bb || bb.text !== b.text) errors.push(`bullet not in the base resume: "${String(b.text).slice(0, 60)}"`);
      if (ids.has(b.id)) errors.push('bullet repeated');
      ids.add(b.id);
    }
  }

  // Projects: subset of base projects, each unchanged.
  const pids = new Set();
  for (const p of t.projects || []) {
    const bp = base.projects.find((x) => x.id === p.id);
    if (!bp || JSON.stringify(bp) !== JSON.stringify(p)) errors.push(`project not in the base resume or changed: "${p.name}"`);
    if (pids.has(p.id)) errors.push('project repeated');
    pids.add(p.id);
  }
  if (!(t.projects || []).length) errors.push('no projects');

  // Word level: every word on the tailored page must be a word on the base page.
  const words = (s) => new Set(s.toLowerCase().match(/[a-z0-9][a-z0-9+#.\-/]*/g) || []);
  const baseWords = words(resumeText(renderResume(base)));
  for (const r of ROLE_TEMPLATES) for (const w of words(r.role)) baseWords.add(w);
  const extra = [...words(resumeText(renderResume(t)))].filter((w) => !baseWords.has(w));
  if (extra.length) errors.push(`words not in the base resume: ${extra.slice(0, 10).join(', ')}`);

  return { ok: errors.length === 0, errors };
}
