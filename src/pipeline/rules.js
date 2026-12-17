// Deterministic writing rules, checked in code on every email (whatever model wrote it).
// Pure functions, no I/O: easy to test.

export const BODY_MIN_WORDS = 120;
export const BODY_MAX_WORDS = 170;
export const FOLLOWUP_MAX_WORDS = 90;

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
];

export const CLICKBAIT = ['urgent', 'quick question', 'you won\'t believe', 'act now', 'opportunity of a lifetime', 'must read', 're: re:', 'free', '!!!'];

export function wordCount(text) {
  return (String(text || '').match(/[A-Za-z0-9][A-Za-z0-9'’.+#/%-]*/g) || []).length;
}

// The signature is appended by code, so the word limits apply to what the model wrote.
export function splitSignature(body, signature) {
  const i = signature ? body.lastIndexOf(signature) : -1;
  return i >= 0 ? body.slice(0, i).trimEnd() : body;
}

// A funded-track email (no job post) must not claim that a posting exists.
export const JOB_POST_CLAIM = /\b(your|the|this|an?|open|current)\s+(job\s+)?(posting|post|opening|openings|vacancy|vacancies|listing|advert|ad)\b|\b(saw|noticed|found|came across)\b[^.]{0,40}\b(role|position|job)\b|\bfor the [^.]{0,40}\b(role|position)\b|\byou(?:'re| are)? hiring for\b|\bapply(ing)? for\b/i;

export function checkRules({ subject, body, signature, kind = 'initial', track = 'job' }) {
  const issues = [];
  const text = splitSignature(String(body || ''), signature);
  const words = wordCount(text);
  const lower = `${subject}\n${text}`.toLowerCase();

  if (kind === 'initial') {
    if (words < BODY_MIN_WORDS) issues.push({ rule: 'word_count', detail: `Body has ${words} words; minimum is ${BODY_MIN_WORDS}` });
    if (words > BODY_MAX_WORDS) issues.push({ rule: 'word_count', detail: `Body has ${words} words; maximum is ${BODY_MAX_WORDS}` });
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
  if (/\[[^\]]*(name|company|role|insert)[^\]]*\]|\{\{|\}\}/i.test(`${subject}\n${text}`)) issues.push({ rule: 'placeholder', detail: 'Contains an unfilled placeholder' });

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

// Technologies a sentence may name. Case-sensitive entries avoid matching everyday words ("go", "rust").
const TECH_CI = ['node.js', 'nodejs', 'express', 'fastapi', 'flask', 'django', 'spring', 'spring boot', 'rails', 'laravel', 'php',
  'typescript', 'javascript', 'python', 'java', 'kotlin', 'scala', 'golang', 'c\\+\\+', 'c#', '\\.net', 'elixir', 'haskell',
  'react', 'next.js', 'nextjs', 'vue', 'angular', 'svelte', 'tailwind', 'postgresql', 'postgres', 'mysql', 'mongodb', 'redis',
  'cassandra', 'dynamodb', 'elasticsearch', 'kafka', 'rabbitmq', 'spark', 'hadoop', 'airflow', 'snowflake', 'bigquery', 'clickhouse',
  'kubernetes', 'k8s', 'docker', 'terraform', 'aws', 'gcp', 'google cloud', 'azure', 'lambda', 'graphql', 'grpc', 'pgvector',
  'tensorflow', 'pytorch', 'scikit-learn', 'opencv', 'yolov5', 'langchain', 'llamaindex', 'openai', 'claude', 'rag', 'nginx',
  'github actions', 'jenkins', 'microservices', 'webhooks', 'whatsapp', 'razorpay', 'stripe', 'flutter', 'react native', 'swiftui'];
const TECH_CS = ['Go', 'Rust', 'Ruby', 'Swift', 'Dart'];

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
