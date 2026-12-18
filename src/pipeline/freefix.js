// Free fixes: deterministic repairs in code (no model call) for the mechanical writing rules, used right after the
// writer answers and behind the Fix button. Paying the model again is only offered when a FACT problem is left
// that code cannot repair (a claim the checker could not back with the brief or the resume).
//
//   - signature: an old signature block (with a LinkedIn link, say) is replaced with the current one;
//   - links other than the signature's GitHub are removed (the sentence carrying one is dropped);
//   - em/en dashes become commas, markdown and bullets become plain sentences, extra "!" become full stops;
//   - safe contractions (I am -> I'm ...) when the email has none; a few banned phrases get plain words;
//   - sentences about funding are dropped;
//   - subject: no colon, at most 6 words;
//   - attribution: an achievement put under the wrong job or project is moved back ("In my Sales Desk CRM project, ...")
//     or the misplaced part is dropped;
//   - company facts: a sentence about them whose numbers or names are not in the research brief is dropped;
//   - over 140 words: the P.S. goes first, then the 30-day plan line, then the longest sentence that is not the hook,
//     a proof number or the ask. Under 100 words is left alone and flagged;
//   - no short sentence: the longest sentence is split at ", and" / ", but" / ";" where that is safe.
import {
  checkRules, splitSignature, sentences, wordCount, FUNDING_RE, linksIn, CONTRACTION_RE, BODY_MAX_WORDS, SUBJECT_MAX_WORDS,
  numbersIn, techIn, isFirstPerson, norm,
} from './rules.js';
import { profileStrings } from '../lib/profile.js';
import { cleanUrl } from './research.js';

const SIGN_OFF = /^(thanks|thank you|best|regards|best regards|cheers|warm regards|kind regards),?\s*$/i;
const PS_LINE = /^\s*p\.?\s?s\.?[\s:,-]/i;
const GREETING = /^\s*(hi|hello|hey|dear)\b[^\n]*,\s*$/i;
const BULLET = /^\s*([-*•▪●>]|\d+[.)])\s+/;
const PLAN = /\b(first|next) 30 days\b/i;
const ASK = /15[- ]minute|part of (?:the|your) (?:engineering )?team|resume is attached|\bjoin (?:the|your)\b/i;

// ---------------------------------------------------------------- parse / render
// The email as parts: greeting line, paragraphs of sentences, sign-off, signature block and P.S. line.
export function parseEmail(body) {
  const lines = String(body || '').replace(/\r\n/g, '\n').split('\n');
  const psAt = lines.findIndex((l) => PS_LINE.test(l));
  const ps = psAt >= 0 ? lines[psAt].trim().replace(/^p\.?\s?s\.?[\s:,-]*/i, '').trim() : null;
  const rest = psAt >= 0 ? lines.filter((_, i) => i !== psAt) : lines;
  let end = -1;
  for (let i = rest.length - 1; i >= 0; i--) if (SIGN_OFF.test(rest[i].trim())) { end = i; break; }
  if (end < 0) return null;
  const head = rest.slice(0, end);
  const firstAt = head.findIndex((l) => l.trim());
  const greeting = firstAt >= 0 && GREETING.test(head[firstAt]) ? head[firstAt].trim() : null;
  const content = greeting ? head.slice(firstAt + 1) : head;
  // Bullet lines become sentences of the paragraph they are in.
  const paragraphs = content.join('\n').split(/\n\s*\n/).map((p) => {
    const ls = p.split('\n').map((l) => l.trim()).filter(Boolean);
    const joined = ls.map((l) => (BULLET.test(l) ? endSentence(cap(l.replace(BULLET, ''))) : l)).join(' ');
    return sentences(joined);
  }).filter((p) => p.length);
  const bullets = content.some((l) => BULLET.test(l));
  return { greeting, paragraphs, signOff: rest[end].trim(), sigBlock: rest.slice(end + 1).join('\n').trim(), ps: ps || null, bullets };
}

export function renderEmail(e, sig) {
  const main = [e.greeting, ...e.paragraphs.filter((p) => p.length).map((p) => p.join(' ')), e.signOff].filter(Boolean).join('\n\n');
  return `${main}\n${sig}${e.ps ? `\n\nP.S. ${e.ps}` : ''}`;
}

function endSentence(s) {
  const t = String(s).trim().replace(/[,;:]+$/, '');
  return /[.?!]$/.test(t) ? t : `${t}.`;
}
const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);
const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

// ---------------------------------------------------------------- small text fixes
export function fixDashes(s) {
  return String(s)
    .replace(/(\d)\s*[–—]\s*(\d)/g, '$1 to $2')
    .replace(/\s*[—–]\s*(?=[.?!]|$)/g, '')
    .replace(/\s*(?:[—–]|\s--)\s*/g, ', ')
    .replace(/,\s*,/g, ',');
}
export function stripMarkdown(s) {
  return String(s).replace(/\*\*|__/g, '').replace(/^#+\s+/, '').replace(/(^|\s)\*(\S[^*]*\S)\*(?=\s|[.,!?]|$)/g, '$1$2');
}

// Safe pairs only, never at the end of a clause ("that is what it is." stays as it is).
const CONTRACTIONS = [
  [/\bI am\b(?!\s*[.,;!?]|$)/g, "I'm"],
  [/\bI would\b(?!\s*[.,;!?]|$)/g, "I'd"],
  [/\bI will\b(?!\s*[.,;!?]|$)/g, "I'll"],
  [/\bI have (?=(?:built|worked|done|been|seen|used|shipped|spent|read|learned|written|made|had|run|led|helped|automated|moved|added|dealt|kept|followed|solved|fixed)\b)/g, "I've "],
  [/\b([Ii])t is\b(?!\s*[.,;!?]|$)/g, "$1t's"],
  [/\b([Tt])hat is\b(?!\s*[.,;!?]|$)/g, "$1hat's"],
  [/\b([Dd])o not\b/g, "$1on't"],
  [/\b([Dd])oes not\b/g, "$1oesn't"],
];
export function addContractions(s) {
  return CONTRACTIONS.reduce((t, [re, to]) => t.replace(re, to), String(s));
}

// Banned phrases that have a plain replacement. The rest stay flagged.
const PLAIN_WORDS = [
  [/\bI came across\b/gi, 'I found'], [/\bcame across\b/gi, 'found'], [/\breaching out\b/gi, 'writing'], [/\breach out\b/gi, 'write'],
  [/\bI wanted to\b/gi, "I'd like to"], [/\bleveraging\b/gi, 'using'], [/\bleverage\b/gi, 'use'], [/\bseamlessly\b/gi, 'smoothly'],
  [/\bseamless\b/gi, 'smooth'], [/\bpassionate about\b/gi, 'keen on'], [/\b(so )?excited to\b/gi, 'keen to'], [/\b(so )?thrilled to\b/gi, 'glad to'],
  [/\bcutting[- ]edge\b/gi, 'modern'], [/\bspearheaded\b/gi, 'led'], [/\btestament to\b/gi, 'sign of'], [/\bdelve into\b/gi, 'dig into'],
  [/\bplease find attached my resume\b/gi, 'my resume is attached'],
];
const DROP_SENTENCE = /\b(i hope this (email )?finds you well|hope you(?: are|'re) doing well)\b/i;
function plainWords(s) {
  return PLAIN_WORDS.reduce((t, [re, to]) => t.replace(re, (m) => (m[0] === m[0].toUpperCase() ? cap(to) : to)), String(s));
}

const SUBJECT_TAIL = new Set(['and', 'or', 'a', 'an', 'the', 'of', 'for', 'with', 'to', 'in', 'on', 'at', 'your', 'my', '+', '&', 'from', 'by', 'about', 'how', 'that']);
export function fixSubject(subject) {
  let s = String(subject || '').trim();
  const question = /\?\s*$/.test(s);
  s = s.replace(/\p{Extended_Pictographic}/gu, '').replace(/!+/g, '').replace(/\s*[—–]\s*/g, ' ').replace(/\s+/g, ' ').trim();
  // "Hevo: schema renames" -> "schema renames" (the part after the colon, when it says something on its own).
  if (s.includes(':')) {
    const after = s.slice(s.indexOf(':') + 1).trim();
    s = wordCount(after) >= 2 ? after.replace(/:/g, ' ') : s.replace(/\s*:\s*/g, ' ');
    s = s.replace(/\s+/g, ' ').trim();
  }
  if (wordCount(s) > SUBJECT_MAX_WORDS) {
    const words = s.replace(/\?$/, '').split(' ');
    const out = [];
    for (const w of words) { if (wordCount([...out, w].join(' ')) > SUBJECT_MAX_WORDS) break; out.push(w); }
    while (out.length > 2 && SUBJECT_TAIL.has(out.at(-1).toLowerCase().replace(/[^a-z+&]/g, ''))) out.pop();
    s = out.join(' ').replace(/[,;.]+$/, '');
    if (question) s = `${s}?`;
  }
  return s;
}

// ---------------------------------------------------------------- attribution
// Which job or project each achievement on the resume belongs to, as word pairs found in only one of them
// ("hybrid search" -> the RAG AI Chatbot project, "1 832" -> the 360 Digital Transformation job).
const GRAM_STOP = new Set(`a an the and or of to in for on at with from by is are was were as it its this that his my i we our their your be been
  has have had into than then so also each every one per via using used use while which who what when where up out over more most less no not all any
  can could would will just only very about across after before both same such them they he she you me`.split(/\s+/));
export function gramsOf(text) {
  const toks = norm(text).replace(/[.]+(\s|$)/g, '$1').split(' ').filter((w) => w && !GRAM_STOP.has(w));
  const out = new Set();
  for (let i = 0; i + 1 < toks.length; i++) out.add(`${toks[i]} ${toks[i + 1]}`);
  return out;
}

function employerAliases(name) {
  const n = String(name || '').trim();
  const words = n.split(/\s+/);
  const out = [n];
  if (words.length > 1 && /^[A-Za-z]{6,}$/.test(words[0])) out.push(words[0]);
  if (words.length > 1 && /^\d+$/.test(words[0])) out.push(`${words[0]}${words.slice(1).map((w) => w[0]).join('').toUpperCase()}`);
  return out;
}

// Owners (jobs and projects) with the word pairs only they have.
export function attributionMap(profile) {
  const owners = [];
  (profile?.experience || []).forEach((e, i) => owners.push({ key: `exp${i}`, kind: 'job', name: e.company, aliases: employerAliases(e.company), texts: e.bullets || [] }));
  (profile?.projects || []).forEach((p, i) => owners.push({ key: `proj${i}`, kind: 'project', name: p.name, aliases: [], texts: p.bullets || [] }));
  const seen = new Map();
  for (const o of owners) {
    o.grams = new Set((o.texts).flatMap((t) => [...gramsOf(t)]));
    for (const g of o.grams) seen.set(g, (seen.get(g) || 0) + 1);
  }
  for (const o of owners) o.unique = new Set([...o.grams].filter((g) => seen.get(g) === 1));
  return owners;
}

// One line per job and project for the writer: where each achievement comes from.
export function attributionLines(profile) {
  const short = (t) => String(t).split(/(?<=[.;:])\s/)[0].split(/\s+/).slice(0, 12).join(' ').replace(/[.,;:]+$/, '');
  return [
    ...(profile?.experience || []).map((e) => `- At ${e.company} (job): ${(e.bullets || []).slice(0, 6).map(short).join('; ')}`),
    ...(profile?.projects || []).map((p) => `- ${p.name} (his own project, not a job; say "in my ${p.name} project"): ${(p.bullets || []).slice(0, 2).map(short).join('; ')}`),
  ];
}

function namedOwner(sentence, owners) {
  const hits = owners.filter((o) => o.kind === 'job' && o.aliases.some((a) => new RegExp(`(^|[^A-Za-z0-9])${esc(a)}(?![A-Za-z0-9])`, 'i').test(sentence)));
  if (hits.length !== 1) return null;
  const o = hits[0];
  return { owner: o, alias: o.aliases.find((a) => new RegExp(`(^|[^A-Za-z0-9])${esc(a)}(?![A-Za-z0-9])`, 'i').test(sentence)) };
}

function foreignHits(text, named, owners) {
  const g = gramsOf(text);
  const by = new Map();
  for (const o of owners) {
    if (o === named) continue;
    const hits = [...o.unique].filter((x) => g.has(x));
    if (hits.length) by.set(o, hits);
  }
  return by;
}

// "At 360 Digital Transformation I moved Sales Desk to a production backend ..." -> "In my Sales Desk CRM project, I moved ...".
function reattribute(s, alias, to) {
  const A = esc(alias);
  let out = s;
  const lead = new RegExp(`^(?:at|while at|while working at|when i was at|during my time at|in my (?:job|role|work) at)\\s+${A}(?:'s)?,?\\s+`, 'i');
  const inner = new RegExp(`,?\\s+(?:at|for|while at|while working at|during my time at|in my (?:job|role|work) at)\\s+${A}(?:'s)?(?![A-Za-z0-9])`, 'i');
  if (lead.test(out)) out = out.replace(lead, '');
  else if (inner.test(out)) out = out.replace(inner, '');
  else return null;
  out = out.replace(/^,\s*/, '').trim();
  if (!out) return null;
  if (!/^I(\b|')/.test(out)) out = out[0].toLowerCase() + out.slice(1);
  const where = to.kind === 'project' ? `In my ${to.name} project` : `At ${to.name}`;
  return `${where}, ${out}`;
}

// Parts of a sentence that can go on their own: ", ..." and "using / with / via / plus / and ..." phrases.
function dropForeignParts(s, named, owners) {
  const body = s.replace(/[.?!]+$/, '');
  const end = s.slice(body.length) || '.';
  const parts = body.split(/(,\s+|\s+(?=(?:using|with|via|plus|and|while|which)\s))/);
  const chunks = [{ sep: '', text: parts[0] }];
  for (let i = 1; i < parts.length; i += 2) chunks.push({ sep: parts[i], text: parts[i + 1] || '' });
  if (foreignHits(chunks[0].text, named, owners).size) return null;
  const kept = chunks.filter((c, i) => i === 0 || !foreignHits(c.text, named, owners).size);
  if (kept.length === chunks.length) return null;
  let out = kept.map((c) => c.sep + c.text).join('').replace(/(,\s*|\s+(?:and|with|using|via|plus|while|which))+\s*$/i, '').trim();
  out = out.replace(/,\s+and\s*$/i, '');
  return `${out}${end}`;
}

/**
 * Checks one sentence for an achievement put under the wrong job (or a project's work put under a job).
 * Returns null when it is fine, { text, note } when repaired, { issue } when it cannot be repaired in code.
 */
export function attributionFix(sentence, owners) {
  const n = namedOwner(sentence, owners);
  if (!n) return null;
  const foreign = foreignHits(sentence, n.owner, owners);
  if (!foreign.size) return null;
  const [to] = [...foreign.entries()].sort((a, b) => b[1].length - a[1].length)[0];
  const own = [...n.owner.unique].filter((g) => gramsOf(sentence).has(g));
  const where = to.kind === 'project' ? `the ${to.name} project` : `the ${to.name} job`;
  if (!own.length) {
    const text = reattribute(sentence, n.alias, to);
    if (text) return { text, note: `Moved "${sentence.slice(0, 60)}..." to ${where} (it is not from ${n.owner.name})`, owner: n.owner.name, to: to.name, grams: [...foreign.values()].flat() };
  } else {
    const text = dropForeignParts(sentence, n.owner, owners);
    if (text) return { text, note: `Removed the part of "${sentence.slice(0, 60)}..." that belongs to ${where}, not ${n.owner.name}`, owner: n.owner.name, to: to.name, grams: [...foreign.values()].flat() };
  }
  return { issue: { rule: 'attribution', detail: `"${sentence}" puts work from ${where} under ${n.owner.name}; say where it really comes from` } };
}

// ---------------------------------------------------------------- company facts
const CAPS_OK = new Set(['i', 'ai', 'api', 'apis', 'saas', 'ceo', 'cto', 'ci', 'cd', 'ui', 'ux', 'ml', 'llm', 'llms', 'rag', 'p.s', 'ok', 'pdf', 'csv', 'sql', 'b2b', 'b2c', 'faq', 'faqs', 'mvp', 'sdk', 'sdks', 'crm', 'erp', 'etl', 'qa', 'devops', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday']);
function specificWords(sentence) {
  const out = [];
  const toks = String(sentence).split(/[\s,;:()"“”‘’?!]+/).filter(Boolean);
  toks.forEach((tok, i) => {
    const t = tok.replace(/'s$/i, '').replace(/[.]+$/, '');
    for (const part of t.split(/[-/]/)) {
      if (!/^[A-Z]/.test(part)) continue;
      if (i === 0 && part === t.split(/[-/]/)[0] && !/[A-Z0-9]/.test(part.slice(1))) continue;
      if (CAPS_OK.has(part.toLowerCase())) continue;
      out.push(part);
    }
  });
  return out;
}

// Words and numbers about the company that may appear in the email: the brief, the job post title, the names.
export function groundingText({ brief, profile, companyName = '', extraText = '', greeting = '' }) {
  const facts = brief ? [
    brief.what_they_build, brief.who_for, ...(brief.recent || []),
    ...(brief.tech_stack || []).map((t) => ({ text: t.name })), ...(brief.hooks || []).map((h) => ({ text: h.company_fact })),
    ...(brief.people || []).map((p) => ({ text: `${p.name}, ${p.role}` })),
  ].filter((f) => f && f.text).map((f) => `${f.text} ${f.date || ''}`) : [];
  return [...facts, profile ? profileStrings(profile).join('\n') : '', companyName, extraText, greeting].join('\n');
}

// "Indian" is backed by "India", "Guides" by "guide".
const nameIn = (w, low) => {
  const x = w.toLowerCase();
  if (x.length < 3) return new RegExp(`(^|[^a-z0-9])${esc(x)}([^a-z0-9]|$)`).test(low);
  return [x, x.replace(/n$/, ''), x.replace(/s$/, ''), x.replace(/es$/, '')].some((v) => v.length >= 3 && low.includes(v));
};

// A sentence about them (not first person) with a number, technology or name that is not in the brief.
export function unsupportedInSentence(sentence, allowed) {
  const low = allowed.toLowerCase();
  const nums = new Set(numbersIn(allowed));
  const out = [];
  for (const n of numbersIn(String(sentence).replace(PLAN, '$1 days'))) if (n !== '15' && !nums.has(n)) out.push(n);
  for (const t of techIn(sentence)) if (!low.includes(t.replace(/\\/g, ''))) out.push(t);
  for (const w of specificWords(sentence)) if (!nameIn(w, low)) out.push(w);
  return [...new Set(out)];
}

// ---------------------------------------------------------------- the fix
/**
 * Applies every free fix and runs the rules again. Returns { subject, body, changes: [plain words], issues: [extra
 * issues code found but could not repair], rules, changed }. The body is returned untouched when nothing changed.
 */
export function codeFix({ subject, body, signature: sig, track = 'job', kind = 'initial', greeting = null, recent = null, names = [], brief = null, profile = null, companyName = '', extraText = '' }) {
  const changes = [];
  const issues = [];
  let subj = subject;
  if (kind === 'initial') {
    subj = fixSubject(subject);
    if (subj !== String(subject || '').trim()) changes.push(`Subject shortened to "${subj}" (no colon, ${SUBJECT_MAX_WORDS} words at most)`);
  }
  const e = parseEmail(body);
  if (!e) {
    const rules = checkRules({ subject: subj, body, signature: sig, kind, track, greeting, recent, names });
    return { subject: subj, body, changes, issues, rules, changed: subj !== subject };
  }
  let dirty = false;
  const note = (t) => { changes.push(t); dirty = true; };
  if (e.sigBlock !== sig) note('Signature replaced with the current one (GitHub link only)');
  if (e.bullets) note('Bullet list turned into plain sentences');
  if (greeting && e.greeting && e.greeting !== greeting) { e.greeting = greeting; note(`Greeting set to "${greeting}"`); }

  const hook = e.paragraphs[0]?.[0] || null;
  const owners = profile ? attributionMap(profile) : [];
  const allowed = brief ? groundingText({ brief, profile, companyName, extraText, greeting: e.greeting || '' }) : null;
  const profileNums = new Set(profile ? numbersIn(profileStrings(profile).join('\n')) : []);
  const isProof = (s) => isFirstPerson(s) && numbersIn(s).some((n) => n !== '15' && profileNums.has(n));
  let bangs = 0;

  // Sentence by sentence (the P.S. too). Returning null drops the sentence.
  const visit = (s, { isPs = false } = {}) => {
    let t = s;
    const before = t;
    t = fixDashes(stripMarkdown(t));
    if (t !== before) note('Dashes and markdown made plain');
    const plain = plainWords(t);
    if (plain !== t) { note(`Plain wording: "${t.slice(0, 50)}..."`); t = plain; }
    if (DROP_SENTENCE.test(t)) { note(`Dropped a stock line ("${t.slice(0, 50)}")`); return null; }
    if (linksIn(t).length) { note(`Dropped a sentence with a link ("${t.slice(0, 50)}...")`); return null; }
    if (FUNDING_RE.test(t)) { note(`Dropped a sentence about funding ("${t.slice(0, 50)}...")`); return null; }
    t = t.replace(/!/g, () => (++bangs > 1 ? '.' : '!'));
    if (owners.length && !isPs) {
      const a = attributionFix(t, owners);
      if (a?.text) { note(a.note); t = a.text; } else if (a?.issue) issues.push(a.issue);
    }
    if (allowed && !isFirstPerson(t) && !ASK.test(t)) {
      const bad = unsupportedInSentence(t, allowed);
      if (bad.length) { note(`Dropped "${t.slice(0, 60)}..." (${bad.join(', ')} is not in the research brief)`); return null; }
    }
    return t;
  };
  e.paragraphs = e.paragraphs.map((p) => p.map((s) => visit(s)).filter(Boolean)).filter((p) => p.length);
  if (e.ps) {
    const p = visit(e.ps, { isPs: true });
    if (p !== e.ps) { e.ps = p ? p.replace(/^p\.?\s?s\.?\s*/i, '') : null; dirty = true; }
  }

  const textOf = () => splitSignature(renderEmail(e, sig), sig);
  // Contractions, only when the email has none.
  if (kind === 'initial' && !CONTRACTION_RE.test(textOf().replace(/’/g, "'"))) {
    const next = e.paragraphs.map((p) => p.map(addContractions));
    if (JSON.stringify(next) !== JSON.stringify(e.paragraphs)) { e.paragraphs = next; note('Contractions added (I\'m, I\'d, it\'s)'); }
  }

  // Length: P.S., then the plan line, then the longest sentence that is not the hook, a proof number or the ask.
  if (kind === 'initial') {
    const words = () => wordCount(textOf());
    if (words() > BODY_MAX_WORDS && e.ps) { e.ps = null; note('Dropped the P.S. to stay under 140 words'); }
    const all = () => e.paragraphs.flatMap((p, pi) => p.map((s, si) => ({ s, pi, si })));
    const drop = (x, why) => { e.paragraphs[x.pi].splice(x.si, 1); e.paragraphs = e.paragraphs.filter((p) => p.length); note(why); };
    if (words() > BODY_MAX_WORDS) {
      const plan = all().find((x) => PLAN.test(x.s));
      if (plan) drop(plan, 'Dropped the 30-day plan line to stay under 140 words');
    }
    const shortOnes = () => all().filter((x) => wordCount(x.s) <= 9 && !/resume is attached/i.test(x.s)).length;
    for (const force of [false, true]) {
      while (words() > BODY_MAX_WORDS) {
        const proofs = all().filter((x) => isProof(x.s));
        const cand = all().filter((x) => x.s !== hook && !ASK.test(x.s) && (force ? proofs[0]?.s !== x.s : !isProof(x.s))
          && !(wordCount(x.s) <= 9 && shortOnes() <= 1))
          .sort((a, b) => wordCount(b.s) - wordCount(a.s));
        if (!cand.length) break;
        drop(cand[0], `Dropped "${cand[0].s.slice(0, 60)}..." to stay under 140 words`);
      }
    }
  }

  // At least one short sentence: split the longest at a clause boundary where both halves stand on their own.
  if (kind === 'initial') {
    const bodySentences = () => e.paragraphs.flat().concat(e.ps ? [`P.S. ${e.ps}`] : []).filter((x) => !/resume is attached/i.test(x));
    if (!bodySentences().some((x) => wordCount(x) <= 9)) {
      const order = e.paragraphs.flatMap((p, pi) => p.map((s, si) => ({ s, pi, si }))).sort((a, b) => wordCount(b.s) - wordCount(a.s));
      for (const x of order) {
        const m = /^(.{12,}?)(?:,\s+(and|but|so)\s+|;\s+)(.{12,})$/.exec(x.s);
        if (!m) continue;
        const left = endSentence(m[1]);
        const right = cap(m[2] && m[2] !== 'and' ? `${m[2]} ${m[3]}` : m[3]);
        if (wordCount(left) < 3 || wordCount(right) < 2 || Math.min(wordCount(left), wordCount(right)) > 9) continue;
        e.paragraphs[x.pi].splice(x.si, 1, left, endSentence(right));
        note('Split a long sentence so one short sentence is in the email');
        break;
      }
    }
  }

  const out = dirty ? renderEmail(e, sig) : body;
  const rules = checkRules({ subject: subj, body: out, signature: sig, kind, track, greeting, recent, names });
  if (issues.length) { rules.issues.push(...issues); rules.passed = false; }
  return { subject: subj, body: out, changes: [...new Set(changes)], issues, rules, changed: dirty || subj !== subject };
}

// ---------------------------------------------------------------- stored fact checks after a free fix
const CONTENT_STOP = new Set('the sender sender\'s his he kartik company team their they them with from that this into have has been about also which'.split(' '));
const contentWords = (t) => [...new Set(norm(t).split(' ').filter((w) => w.length >= 4 && !CONTENT_STOP.has(w)))];

// A company claim the checker could not tie to a URL, but every name, number and term in it is in one brief fact
// (and at least three of its words): tied to that fact's source in code.
export function briefBacked(claim, brief) {
  const facts = [
    brief?.what_they_build, brief?.who_for, ...(brief?.recent || []),
    ...(brief?.hooks || []).map((h) => ({ text: h.company_fact, source_url: h.source_url })),
  ].filter((f) => f && f.text && f.source_url);
  const spec = [...specificWords(claim), ...numbersIn(claim), ...techIn(claim)].map((x) => x.toLowerCase());
  const words = contentWords(claim);
  for (const f of facts) {
    const low = f.text.toLowerCase();
    const fw = new Set(contentWords(f.text));
    if (spec.length && spec.every((x) => low.includes(x) || numbersIn(f.text).includes(x)) && words.filter((w) => fw.has(w)).length >= 3) return cleanUrl(f.source_url) ? f.source_url : null;
  }
  return null;
}

// The words of the claim that were in the old text are mostly gone from the new one: the sentence was removed.
function claimGone(claim, oldText, newText) {
  const o = ` ${norm(oldText)} `;
  const n = ` ${norm(newText)} `;
  const inOld = contentWords(claim).filter((w) => o.includes(` ${w} `));
  if (inOld.length < 3) return false;
  return inOld.filter((w) => n.includes(` ${w} `)).length / inOld.length < 0.34;
}

// A claim about work put under the wrong employer that no sentence of the new text repeats.
function attributionGone(claim, newText, owners) {
  const n = namedOwner(claim, owners);
  if (!n) return false;
  const foreign = [...foreignHits(claim, n.owner, owners).values()].flat();
  if (!foreign.length) return false;
  return !sentences(newText).some((s) => namedOwner(s, owners)?.owner === n.owner && foreign.some((g) => gramsOf(s).has(g)));
}

/**
 * The stored fact check after a free fix (no model call): claims whose sentence was removed or repaired, and company
 * claims that one brief fact backs, are resolved; the rest stay. Grounding issues are recomputed by the caller.
 */
export function resolveStoredClaims(checker, { oldText, newText, brief, profile }) {
  if (!checker) return checker;
  const owners = profile ? attributionMap(profile) : [];
  const resolved = [];
  const claims = (checker.claims || []).map((c) => {
    if (c.kind === 'opinion' || c.verified) return c;
    let how = null;
    if (c.about === 'company') {
      const url = briefBacked(c.claim, brief);
      if (url) how = `backed by the research brief (${url})`;
    } else if (attributionGone(c.claim, newText, owners)) how = 'the misplaced part was moved or removed';
    if (!how && claimGone(c.claim, oldText, newText)) how = 'the sentence was removed';
    if (!how) return c;
    resolved.push({ claim: c.claim, how });
    return { ...c, verified: true, why: null, resolved_by: `free fix: ${how}` };
  });
  const open = claims.filter((c) => c.kind === 'fact' && !c.verified);
  const openText = new Set(open.map((c) => c.claim));
  // Writer-cited URLs that are not in the brief: resolved the same way as company claims.
  const otherIssues = (checker.issues || []).filter((i) => !/^unsupported_(company|candidate)_claim$|^unsupported_(number|tech)$/.test(i.rule)).filter((i) => {
    if (i.rule !== 'company_claim_source') return true;
    const m = /"(.+)"$/.exec(i.detail);
    return !(m && (briefBacked(m[1], brief) || claimGone(m[1], oldText, newText)));
  });
  const issues = [...otherIssues, ...open.filter((c) => openText.has(c.claim)).map((c) => ({ rule: c.about === 'company' ? 'unsupported_company_claim' : 'unsupported_candidate_claim', detail: `"${c.claim}": ${c.why}` }))];
  return { ...checker, claims, issues, resolved };
}
