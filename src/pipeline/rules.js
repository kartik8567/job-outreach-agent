// Deterministic writing rules, checked in code on every email (whatever model wrote it).
// Pure functions, no I/O: easy to test.

export const BODY_MIN_WORDS = 100;
export const BODY_MAX_WORDS = 140;
// Subjects stay short: curiosity or a specific compliment, under 7 words.
export const SUBJECT_MAX_WORDS = 6;
// Sentences that open with "I": more than this reads like a list of claims about himself.
export const MAX_I_SENTENCES = 3;
// The whole message (signature included) may carry one link: his GitHub or portfolio.
export const MAX_LINKS = 1;
export const FOLLOWUP_MAX_WORDS = 90;
// Answers to a company's reply: about 60 to 140 words; a gracious answer to a "no" can be shorter.
export const REPLY_MIN_WORDS = 50;
export const REPLY_MAX_WORDS = 160;
export const REJECTION_MIN_WORDS = 20;
// "[fill in: expected salary]": a part only Kartik can write (salary, start date, notice period). Never sent as is.
export const FILL_IN_RE = /\[\s*fill in\b[^\]]*\]/gi;
export const fillIns = (text) => String(text || '').match(FILL_IN_RE) || [];

// Phrases that make an email read as templated or AI-written, plus words the brief bans outright.
export const BANNED = [
  'i hope this email finds you well', 'i hope this finds you well', 'hope you are doing well', 'hope you\'re doing well',
  'passionate', 'passion', 'leverage', 'leveraging', 'synergy', 'synergies', 'delve', 'delving',
  'support you', 'supporting you guys', 'support your team',
  'i am writing to express', 'i\'m writing to express', 'to whom it may concern', 'dear sir', 'dear sir/madam', 'dear hiring manager',
  'cutting-edge', 'cutting edge', 'game-changer', 'game changer', 'revolutionize', 'revolutionise', 'innovative solutions',
  'thrilled', 'excited to apply', 'dynamic team', 'fast-paced environment', 'go-getter', 'team player', 'hard-working', 'hardworking',
  'rockstar', 'ninja', 'wizard', 'tapestry', 'testament to', 'in today\'s fast-paced', 'unlock', 'seamless', 'seamlessly',
  'robust solutions', 'spearheaded', 'esteemed', 'kindly do the needful', 'please find attached my resume',
  'i would be a great fit', 'perfect fit', 'look no further', 'as an ai',
  'i am excited to', 'i\'m excited to', 'i am so excited to', 'i\'m so excited to', 'i am thrilled to', 'i\'m thrilled to',
  'passionate about', 'excited', 'i came across', 'came across your', 'reach out', 'reaching out', 'i wanted to', 'innovative',
];

// Typed like a person: at least one contraction (I'm, I'd, it's ...).
export const CONTRACTION_RE = /\b(i'm|i'd|i've|i'll|it's|that's|you're|we're|they're|you've|don't|doesn't|can't|isn't|aren't|there's|here's|let's|what's|who's|didn't|wasn't|won't|couldn't|wouldn't)\b/i;
// A gap idea is an idea or a question, never a verdict on their product.
export const CRITICISM_RE = /\b(you lack|lacks|lacking|is missing|are missing|you don'?t have|you do not have|doesn'?t support|does not support|you should|you need to|falls? short|you forgot|you haven'?t)\b/i;
// "A, B and C" with short items: fine once, a pattern when it shows up in paragraph after paragraph.
const TRIPLET_RE = /\b[\w.+#-]+(?: [\w.+#-]+){0,2}, [\w.+#-]+(?: [\w.+#-]+){0,2},? (?:and|or) [\w.+#-]+/i;
export function tripletParagraphs(text) {
  return String(text || '').split(/\n\s*\n/).filter((p) => TRIPLET_RE.test(p.replace(/\([^)]*\)/g, ''))).length;
}

// Funding news is only how a startup was found. The email itself never mentions money, rounds or investors.
// "raised an early alert" is not funding: a raise counts only with money, a round or investors after it.
export const FUNDING_RE = /\b(?:rais(?:e|ed|es|ing)\s+(?:(?:a|an|its|their|the|fresh|new|over|about|nearly|around|up to|another|more)\s+)*(?:[$₹€£]|rs\b|inr\b|usd\b|\d|rounds?\b|funding|capital|money|seed|series|pre-?seed|crores?|millions?|billions?|cr\b|from\b|led by)|(?:the|your|their|this|latest|recent|new|big) raise\b|fund(?:ing|ed|raise|raising)|fundrais\w*|series [a-f]\b|pre-?seed|seed[- ](?:round|funding|stage|capital)|(?:your|their|new|lead|existing|marquee|top|angel) investors?|investors? (?:led|like|such as|including|backed)|valuations?|backed by|venture capital|vcs?|crores?|lakhs? (?:in|of)|unicorn|(?:million|billion) (?:in|round|funding|dollars)|(?:the|your|this|latest|recent|new|funding|seed|series [a-f]|bridge) round|congrat\w* on the (?:round|raise|funding))\b|(?:\$|₹|\brs\.?\s?|\binr\s?|\busd\s?)\d[\d,.]*\s?(?:k|m|mn|million|bn|billion|cr|crore|lakh)?\b|\b\d+(?:\.\d+)?\s?(?:cr|mn|bn)\b/i;

// URLs as people write them in plain text (with or without the scheme). Email addresses are not links.
export const LINK_RE = /(?<![@\w.-])(?:https?:\/\/[^\s<>()]+|www\.[^\s<>()]+|(?:[a-z0-9-]+\.)+(?:com|io|dev|in|me|app|ai|co|org|net|xyz|tech|site)\/[^\s<>()]*)/gi;
export function linksIn(text) {
  return String(text || '').match(LINK_RE) || [];
}
const OK_LINK = /^(?:https?:\/\/)?(?:www\.)?(?:github\.com\/|[^/\s]*portfolio[^/\s]*\/?|[^/\s]+\.(?:dev|me|site)\/?$)/i;

const EMOJI_RE = /\p{Extended_Pictographic}/u;

// The first real sentence after the greeting: compared with recent emails so openings do not repeat.
export function openingOf(text) {
  const lines = String(text || '').split('\n').map((l) => l.trim()).filter(Boolean);
  const start = /^(hi|hello|hey|dear)\b/i.test(lines[0] || '') ? 1 : 0;
  return sentences(lines.slice(start).join(' '))[0] || '';
}

// Word-pair overlap (0..1) after removing names that differ between emails (company, product, person).
function cleanWords(t, strip = []) {
  let x = ` ${norm(t)} `;
  for (const n of strip) if (n && norm(n)) x = x.split(` ${norm(n)} `).join(' x ');
  return x.trim().split(' ').filter(Boolean);
}

export function similarity(a, b, strip = []) {
  const clean = (t) => cleanWords(t, strip);
  const pairs = (w) => new Set(w.slice(0, -1).map((v, i) => `${v} ${w[i + 1]}`));
  const A = pairs(clean(a));
  const B = pairs(clean(b));
  if (!A.size || !B.size) return 0;
  let n = 0;
  for (const p of A) if (B.has(p)) n++;
  return n / Math.min(A.size, B.size);
}

// recent: [{ subject, opening, names: [company name, ...] }] from the last emails written.
// "Your X and a pipeline I built" and its cousins: the subject template the first emails all fell into.
export const SUBJECT_TEMPLATE_RE = /\band (?:a|an|my|one|the|some)\b[^?]*\bI (?:built|made|shipped|wrote|did)\s*$/i;
export const SUBJECT_TEMPLATE_TEXT = '"Your <thing> and a <thing> I built" (or any "... and a ... I built")';

// The shape of a subject: small function words kept, everything else (names, products, nouns) folded into X.
// "Your TITAN 30 and a lead pipeline I built" and "Your Stripe sandbox run and a pipeline I built" have the same shape.
const SHAPE_WORDS = new Set("your you a an the and my i i've i'd built made for with on of to in about at from how what why could would can is are this that we our me it +".split(' '));
export function subjectShape(subject) {
  const out = [];
  for (const w of String(subject || '').replace(/’/g, "'").split(/\s+/).filter(Boolean)) {
    const lw = w.toLowerCase().replace(/[^a-z'+]/g, '');
    const tok = SHAPE_WORDS.has(lw) ? lw : 'X';
    if (!(tok === 'X' && out.at(-1) === 'X')) out.push(tok);
  }
  return out.join(' ') + (/\?\s*$/.test(String(subject || '')) ? ' ?' : '');
}
// A shape is only distinctive enough to compare when it has at least two function words.
const shapeCounts = (shape) => shape.split(' ').filter((t) => t !== 'X' && t !== '?').length >= 2;
export const SUBJECT_SHAPE_WINDOW = 10;

// Kinds of subject, so consecutive emails differ in structure, not only in wording. The writer is told which one to use.
export const SUBJECT_STYLES = {
  question: 'a short, specific question to them that ends with a question mark (for example "How do you keep offline installs in sync?")',
  statement: 'a plain statement about their product, no mention of him (for example "Fixing bad records before they land")',
  short: '3 to 5 words, mostly lowercase, like a note to a colleague (for example "loved the sandbox demo")',
  pairing: 'their feature plus one thing of his, joined with a plus sign (for example "AutoMatch + a dedupe pipeline")',
};
export function subjectStyleOf(subject) {
  const s = String(subject || '').trim();
  if (/\?$/.test(s)) return 'question';
  if (/ \+ /.test(s) || /\b(I built|I made|my)\b/i.test(s)) return 'pairing';
  const words = s.split(/\s+/).filter(Boolean);
  if (words.length <= 5 && s === s.toLowerCase()) return 'short';
  return 'statement';
}
// The style least used in the last 6 subjects, never one of the last two styles. "Short lowercase" and the
// pairing style start with a handicap so they stay occasional (3 of 5 short lines read like a template).
const STYLE_ORDER = ['question', 'statement', 'short', 'pairing'];
export function pickSubjectStyle(recentSubjects = []) {
  const recent = recentSubjects.map(subjectStyleOf);
  const used = { question: 0, statement: 0, short: 0.5, pairing: 1 };
  recent.slice(0, 6).forEach((st) => { used[st] += 1; });
  const blocked = new Set(recent.slice(0, 2));
  const pool = STYLE_ORDER.filter((k) => !blocked.has(k));
  return pool.sort((x, y) => used[x] - used[y] || STYLE_ORDER.indexOf(x) - STYLE_ORDER.indexOf(y))[0];
}

export function repeatIssues({ subject, text }, recent = [], names = []) {
  const issues = [];
  const opening = openingOf(text);
  const head = (t, strip) => cleanWords(t, strip).slice(0, 5).join(' ');
  for (const r of recent) {
    const strip = [...names, ...(r.names || [])];
    if (opening && r.opening && (similarity(opening, r.opening, strip) >= 0.5 || (cleanWords(opening).length >= 5 && head(opening, strip) === head(r.opening, strip)))) {
      issues.push({ rule: 'repeat', detail: `Opening is too close to a recent email ("${r.opening.slice(0, 70)}"). Start differently.` });
      break;
    }
  }
  for (const r of recent) {
    const strip = [...names, ...(r.names || [])];
    if (subject && r.subject && (norm(subject) === norm(r.subject) || similarity(subject, r.subject, strip) >= 0.6)) {
      issues.push({ rule: 'repeat', detail: `Subject is too close to a recent one ("${r.subject}"). Write a different subject.` });
      break;
    }
  }
  const shape = subject ? subjectShape(subject) : '';
  if (shape && shapeCounts(shape) && !issues.some((i) => i.detail.startsWith('Subject'))) {
    const same = recent.slice(0, SUBJECT_SHAPE_WINDOW).find((r) => r.subject && subjectShape(r.subject) === shape);
    if (same) issues.push({ rule: 'repeat', detail: `Subject has the same pattern as a recent one ("${same.subject}"). Use a different kind of subject.` });
  }
  if (subject && !issues.some((i) => i.detail.startsWith('Subject'))) {
    const st = subjectStyleOf(subject);
    const prev = recent.slice(0, 5).map((r) => r.subject).filter(Boolean).map(subjectStyleOf);
    if (st === 'short' && prev.filter((x) => x === 'short').length >= 2) {
      issues.push({ rule: 'repeat', detail: 'Subject is another short lowercase line, and 2 of the last 5 already were. Write a specific question or a plain statement instead.' });
    } else if (prev.length >= 2 && prev[0] === st && prev[1] === st) {
      issues.push({ rule: 'repeat', detail: `Subject is the same kind (${st}) as the last two. Use a different kind of subject.` });
    }
  }
  return issues;
}

export const CLICKBAIT = ['urgent', 'quick question', 'you won\'t believe', 'act now', 'opportunity of a lifetime', 'must read', 're: re:', 'free', '!!!'];

export function wordCount(text) {
  return (String(text || '').match(/[A-Za-z0-9][A-Za-z0-9'’.+#/%-]*/g) || []).length;
}

// The signature is appended by code, so the word limits apply to what the model wrote.
// The email as written (greeting to sign-off), plus a P.S. line that follows the signature.
export function splitSignature(body, signature) {
  const i = signature ? body.lastIndexOf(signature) : -1;
  if (i < 0) return body;
  const ps = body.slice(i + signature.length).trim();
  return `${body.slice(0, i).trimEnd()}${/^p\.s\./i.test(ps) ? `\n\n${ps}` : ''}`;
}

// A funded-track email (no job post) must not claim that a posting exists.
export const JOB_POST_CLAIM = /\b(your|the|this|an?|open|current)\s+(job\s+)?(posting|post|opening|openings|vacancy|vacancies|listing|advert|ad)\b|\b(saw|noticed|found|came across)\b[^.]{0,40}\b(role|position|job)\b|\bfor the [^.]{0,40}\b(role|position)\b|\byou(?:'re| are)? hiring for\b|\bapply(ing)? for\b/i;

export function checkRules({ subject, body, signature, kind = 'initial', track = 'job', greeting = null, recent = null, names = [], replyKind = null }) {
  const issues = [];
  const text = splitSignature(String(body || ''), signature);
  const words = wordCount(text);
  const lower = `${subject}\n${text}`.toLowerCase().replace(/’/g, "'");

  if (kind === 'initial') {
    if (words < BODY_MIN_WORDS) issues.push({ rule: 'word_count', detail: `Body has ${words} words; minimum is ${BODY_MIN_WORDS}` });
    if (words > BODY_MAX_WORDS) issues.push({ rule: 'word_count', detail: `Body has ${words} words; maximum is ${BODY_MAX_WORDS}` });
  } else if (kind === 'reply') {
    const min = replyKind === 'rejection' ? REJECTION_MIN_WORDS : REPLY_MIN_WORDS;
    // A [fill in: ...] note is replaced by Kartik's own words, so it does not count toward the limit.
    const replyWords = wordCount(text.replace(FILL_IN_RE, ''));
    if (replyWords < min || replyWords > REPLY_MAX_WORDS) issues.push({ rule: 'word_count', detail: `Reply has ${replyWords} words; keep it between ${min} and ${REPLY_MAX_WORDS}` });
  } else if (words > FOLLOWUP_MAX_WORDS || words < 30) {
    issues.push({ rule: 'word_count', detail: `Follow-up has ${words} words; keep it between 30 and ${FOLLOWUP_MAX_WORDS}` });
  }

  for (const phrase of BANNED) {
    const re = new RegExp(`(^|[^a-z])${phrase.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}($|[^a-z])`, 'i');
    if (re.test(lower)) issues.push({ rule: 'banned_phrase', detail: `Uses "${phrase}"` });
  }
  if (/—|\s--\s/.test(`${subject}\n${text}`)) issues.push({ rule: 'em_dash', detail: 'Contains an em dash' });
  const bangs = (text.match(/!/g) || []).length;
  if (bangs > 1) issues.push({ rule: 'exclamation', detail: `${bangs} exclamation marks; max is 1` });
  if (/^\s*([-*•▪●>]|\d+[.)])\s+/m.test(text)) issues.push({ rule: 'bullets', detail: 'Body contains a bullet or numbered list' });
  if (/\*\*|__|^#+\s/m.test(text)) issues.push({ rule: 'markdown', detail: 'Body contains markdown formatting' });
  if (/\[[^\]]*(name|company|role|insert)[^\]]*\]|\{\{|\}\}/i.test(`${subject}\n${text}`.replace(FILL_IN_RE, ''))) issues.push({ rule: 'placeholder', detail: 'Contains an unfilled placeholder' });

  const fund = FUNDING_RE.exec(`${String(subject || '').replace(/^re:\s*/i, '')}\n${text}`);
  if (fund) issues.push({ rule: 'funding', detail: `Mentions funding or money ("${fund[0].trim()}"). Talk about what they build, not their round.` });

  const voice = /\byour (resume|cv)\b/i.exec(text);
  if (voice) issues.push({ rule: 'voice', detail: `Says "${voice[0]}"; it is his own ("My resume is attached")` });

  // Sentences that start with "I" (greeting and sign-off excluded).
  const own = sentences(text.split('\n').filter((l) => !/^\s*(hi|hello|hey|dear)\b.*,\s*$/i.test(l) && !/^\s*(thanks|thank you|best|regards|cheers)\b/i.test(l)).join('\n'))
    .filter((x) => /^I(?:\b|'|’)/.test(x)).length;
  if (own > MAX_I_SENTENCES) issues.push({ rule: 'i_sentences', detail: `${own} sentences start with "I"; at most ${MAX_I_SENTENCES}` });

  const links = linksIn(body);
  if (links.length > MAX_LINKS) issues.push({ rule: 'links', detail: `${links.length} links in the email (signature included); at most ${MAX_LINKS}` });
  const odd = links.find((l) => !OK_LINK.test(l));
  if (odd) issues.push({ rule: 'links', detail: `Only a GitHub or portfolio link is allowed ("${odd}")` });

  const first = text.split('\n').map((l) => l.trim()).find(Boolean) || '';
  if (greeting && first !== greeting) issues.push({ rule: 'greeting', detail: `Start with "${greeting}"` });
  else if (!greeting && !/^(hi|hello) [^\n]{1,60},$/i.test(first)) issues.push({ rule: 'greeting', detail: 'Start with "Hi <first name>," or "Hi <Company> team,"' });

  if (recent?.length && kind === 'initial') issues.push(...repeatIssues({ subject, text }, recent, names));

  if (kind === 'initial') {
    const plain = text.replace(/’/g, "'");
    if (!CONTRACTION_RE.test(plain)) issues.push({ rule: 'contractions', detail: 'No contractions; write the way people type ("I\'m", "I\'d", "it\'s")' });
    const crit = CRITICISM_RE.exec(plain);
    if (crit) issues.push({ rule: 'tone', detail: `Reads as criticism ("${crit[0]}"); offer the idea as a suggestion or a question` });
    if (tripletParagraphs(text) >= 2) issues.push({ rule: 'lists', detail: 'Several paragraphs stack "X, Y and Z" lists; keep at most one' });
    const body = sentences(text.split('\n').filter((l) => !/^\s*(hi|hello|hey|dear)\b.*,\s*$/i.test(l) && !/^\s*(thanks|thank you|best|regards|cheers)\b/i.test(l)).join('\n'))
      .filter((x) => !/resume is attached/i.test(x));
    if (body.length && !body.some((x) => wordCount(x) <= 9)) issues.push({ rule: 'punchy', detail: 'Add one short sentence (9 words or fewer) so it does not read as one long block' });
    if (!/15[- ]minute/i.test(text)) issues.push({ rule: 'ask', detail: 'Ask for a 15-minute call' });
  }

  if (track === 'funded' && kind === 'initial') {
    const m = JOB_POST_CLAIM.exec(`${subject}\n${text}`);
    if (m) issues.push({ rule: 'no_job_post', detail: `Funded-startup email must not claim a job posting exists ("${m[0]}")` });
  }

  const s = String(subject || '').trim();
  if (!s) issues.push({ rule: 'subject', detail: 'Subject is empty' });
  if (s.length > 90) issues.push({ rule: 'subject', detail: `Subject is ${s.length} characters; keep it under 90` });
  if (/!/.test(s)) issues.push({ rule: 'subject', detail: 'Subject has an exclamation mark' });
  if (s && s === s.toUpperCase() && /[A-Z]{4}/.test(s)) issues.push({ rule: 'subject', detail: 'Subject is all caps' });
  for (const c of CLICKBAIT) if (s.toLowerCase().includes(c)) issues.push({ rule: 'subject', detail: `Subject reads as clickbait ("${c}")` });
  if (kind === 'initial' && /\b(application for|applying for)\b/i.test(s)) issues.push({ rule: 'subject', detail: 'Subject reads like a form ("Application for")' });
  if (kind === 'initial' && /opportunit/i.test(s)) issues.push({ rule: 'subject', detail: 'Subject says "opportunity"; name what you want to talk about instead' });
  if (kind === 'initial' && wordCount(s) > SUBJECT_MAX_WORDS) issues.push({ rule: 'subject', detail: `Subject has ${wordCount(s)} words; keep it under 7` });
  if (kind === 'initial' && /:/.test(s)) issues.push({ rule: 'subject', detail: 'Subject has a colon, which reads like a template' });
  if (kind === 'initial' && SUBJECT_TEMPLATE_RE.test(s)) issues.push({ rule: 'subject', detail: 'Subject uses the "Your X and a Y I built" template; write a different kind of subject' });
  if (EMOJI_RE.test(s)) issues.push({ rule: 'subject', detail: 'Subject has an emoji' });

  return { passed: issues.length === 0, words, issues };
}

// Normalise text for "is this claim really in the source" checks.
export function norm(s) {
  return String(s || '').toLowerCase().replace(/[’']/g, "'").replace(/[^a-z0-9%+.#' ]+/g, ' ').replace(/\s+/g, ' ').trim();
}

// Numbers as written ("5,000+", "80%", "1,832") normalised to digits so "5000" matches "5,000".
export function numbersIn(text) {
  return [...String(text || '').matchAll(/(?<![A-Za-z0-9])\d[\d,]*(?:\.\d+)?(?![A-Za-z0-9])/g)].map((m) => m[0].replace(/,/g, '').replace(/\.0+$/, ''));
}

// Technologies a sentence may name. Case-sensitive entries avoid matching everyday words ("go", "rust", "react in real time").
const TECH_CI = ['node.js', 'nodejs', 'fastapi', 'flask', 'django', 'spring boot', 'rails', 'laravel', 'php',
  'typescript', 'javascript', 'python', 'java', 'kotlin', 'scala', 'golang', 'c\\+\\+', 'c#', '\\.net', 'elixir', 'haskell',
  'next.js', 'nextjs', 'vue', 'angular', 'svelte', 'tailwind', 'postgresql', 'postgres', 'mysql', 'mongodb', 'redis',
  'cassandra', 'dynamodb', 'elasticsearch', 'kafka', 'rabbitmq', 'hadoop', 'airflow', 'snowflake', 'bigquery', 'clickhouse',
  'kubernetes', 'k8s', 'docker', 'terraform', 'aws', 'gcp', 'google cloud', 'azure', 'lambda', 'graphql', 'grpc', 'pgvector',
  'tensorflow', 'pytorch', 'scikit-learn', 'opencv', 'yolov5', 'langchain', 'llamaindex', 'openai', 'claude', 'rag', 'nginx',
  'github actions', 'jenkins', 'microservices', 'webhooks', 'whatsapp', 'razorpay', 'stripe', 'flutter', 'react native', 'swiftui'];
const TECH_CS = ['Go', 'Rust', 'Ruby', 'Swift', 'Dart', 'React', 'Express', 'Spark', 'Spring'];

export function techIn(text) {
  const found = new Set();
  const s = String(text || '');
  for (const t of TECH_CI) if (new RegExp(`(^|[^a-z0-9])${t}($|[^a-z0-9])`, 'i').test(s)) found.add(t.replace(/\\/g, '').toLowerCase());
  for (const t of TECH_CS) if (new RegExp(`(^|[^A-Za-z0-9-])${t}($|[^A-Za-z0-9+#-])`).test(s)) found.add(t.toLowerCase());
  return [...found];
}

// Sentences written about Kartik himself (first person).
export function isFirstPerson(sentence) {
  return /(^|[^a-z])(i|i'm|i've|i'd|i'll|my|me|myself)([^a-z]|$)/i.test(sentence);
}

export function sentences(text) {
  return String(text || '').split(/\n+/).flatMap((line) => line.split(/(?<=[.?!])\s+(?=[A-Z0-9"'])/)).map((s) => s.trim()).filter(Boolean);
}
