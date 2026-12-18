// Which of Kartik's projects an email leads with. Chosen in code, before the writer runs, from what the company
// builds: AI products get the RAG chatbot, drones / robotics / sensing get BlazeEye or SignalMind, data-reliability and
// developer tools get the Sales Desk production backend, and so on. The writer is given only the chosen project (and at
// most one secondary), and a rule checks the email really leads with it. Consecutive emails do not lead with the same
// project when a good alternative exists, and never three times in a row.
import { numbersIn } from './rules.js';

// Each proof: how to find its resume items (`match` on the item text), how to tell the email used it (`mention`), and
// the words that name it (`name`), used to keep other projects out of the email.
export const PROOFS = {
  rag: { label: 'RAG AI chatbot', match: /RAG-based|Retrieval-augmented/i, mention: /\b(rag|chatbot|retrieval|pgvector|hybrid search)\b/i, name: /\brag\b|rag-based|retrieval/i },
  automation: { label: 'AI content automation pipeline', match: /content automation/i, mention: /content automation|automation pipeline|full-time interns|days to seconds/i, name: /content automation/i },
  blazeeye: { label: 'BlazeEye fire detection', match: /Detects fire/i, mention: /\bblazeeye\b|\bfires?\b/i, name: /\bblazeeye\b/i },
  signalmind: { label: 'SignalMind traffic management', match: /Detects vehicles/i, mention: /\bsignalmind\b|\btraffic\b|\bvehicles?\b/i, name: /\bsignalmind\b/i },
  salesdesk: { label: 'Sales Desk production backend', match: /production backend|Built Sales Desk/i, mention: /\bsales desk\b/i, name: /\bsales desk\b/i },
  leadpipeline: { label: 'lead pipeline (Lead Engine)', match: /lead pipeline|Lead collection/i, mention: /\blead (pipeline|engine)\b|1,?832|\b903\b|de-?duplicat|duplicates/i, name: /\blead (pipeline|engine)\b/i },
  payments: { label: 'Razorpay checkout', match: /Razorpay/i, mention: /razorpay|checkout/i, name: /razorpay/i },
  whatsapp: { label: 'WhatsApp team inbox', match: /WhatsApp Business Cloud API/i, mention: /whatsapp/i, name: /whatsapp (inbox|business)/i },
  ticketing: { label: 'internal ticketing platform', match: /ticketing system/i, mention: /ticket/i, name: /ticketing/i },
  video: { label: 'secure video platform', match: /video platform/i, mention: /video|hls|recordings/i, name: /video platform/i },
};

// Fields, with the proofs that fit them best first. Scored by how many different terms of the field appear.
export const PROOF_FIELDS = [
  { key: 'ai', label: 'AI / LLM / agents', proofs: ['rag', 'automation'],
    re: /\b(ai|llms?|genai|gpt|chatgpt|claude|gemini|perplexity|agents?|agentic|rag|chatbots?|copilots?|language models?|embeddings?|mcp|nlp|machine learning)\b/gi },
  { key: 'vision', label: 'drones / robotics / vision / hardware', proofs: ['blazeeye', 'signalmind'],
    re: /\b(drones?|uavs?|cuas|aerial|robot\w*|computer vision|cameras?|vision|hardware|iot|sensors?|sensing|edge devices?|autonomous|satellites?|defen[cs]e|lidar|imaging|plasma|semiconductors?|characteri[sz]\w*|production line|real[- ]time detection)\b/gi },
  { key: 'devtools', label: 'developer tools / infrastructure / data reliability', proofs: ['salesdesk', 'leadpipeline'],
    re: /\b(developers?|devtools?|sdks?|apis?|infrastructure|ci\/cd|observability|integrations?|connectors?|workflows?|exactly-once|idempoten\w*|distributed|temporal|kubernetes|helm|self-hosted|air-gapped|open[- ]source|repos?|databases?|data pipelines?|etl|reliability)\b/gi },
  { key: 'fintech', label: 'fintech / payments / insurance', proofs: ['leadpipeline', 'payments'],
    re: /\b(fintech|payments?|lending|loans?|insurance|insurtech|payouts?|banking|upi|invoices?|billing|credit|wealth|ledgers?|accounting|reconcil\w*|stripe|razorpay)\b/gi },
  { key: 'crm', label: 'CRM / sales / marketing', proofs: ['leadpipeline', 'salesdesk', 'whatsapp'],
    re: /\b(crm|sales|marketing|leads?|brands?|customer engagement|whatsapp|messaging|outreach|martech|campaigns?)\b/gi },
  { key: 'content', label: 'content / publishing', proofs: ['automation', 'rag'],
    re: /\b(content|publish\w*|seo|geo|copywriting|articles?|blogs?|newsletters?)\b/gi },
  { key: 'work', label: 'work management', proofs: ['ticketing', 'salesdesk'],
    re: /\b(work management|project management|issue tracking|tickets?|ticketing|wiki|kanban|task management)\b/gi },
  { key: 'edtech', label: 'edtech / video', proofs: ['video', 'rag'],
    re: /\b(edtech|video|streaming|courses?|students?|learning platform)\b/gi },
];

// No clear field: rotate among the strongest projects.
const ROTATION = ['salesdesk', 'rag', 'leadpipeline'];

export function fieldScores(text) {
  const t = String(text || '');
  return PROOF_FIELDS.map((f) => ({ ...f, score: new Set((t.match(f.re) || []).map((m) => m.toLowerCase().replace(/s$/, ''))).size }))
    .filter((f) => f.score > 0)
    .sort((a, b) => b.score - a.score || PROOF_FIELDS.indexOf(a) - PROOF_FIELDS.indexOf(b));
}

// Resume items (profileItems) for a proof.
export function proofItems(key, items) {
  const p = PROOFS[key];
  return p ? items.filter((i) => p.match.test(i.text)) : [];
}

/**
 * Picks the primary proof (and at most one secondary) for a company.
 * text: what they build (fieldText of the brief, plus the job title); recent: proof keys of the latest emails to
 * other companies, newest first; items: profileItems(profile).
 */
export function chooseProof({ text, recent = [], items }) {
  const fields = fieldScores(text);
  const top = fields.filter((f) => f.score >= Math.max(1, fields[0]?.score - 2)).slice(0, 2);
  let candidates;
  if (top.length) {
    // A strong second field (3+ terms) offers its lead project before the first field's backup.
    const [a, b] = top;
    candidates = b && b.score >= 3
      ? [a.proofs[0], b.proofs[0], ...a.proofs.slice(1), ...b.proofs.slice(1)]
      : [...a.proofs, ...(b ? b.proofs : [])];
  } else {
    // Least recently used first.
    const age = (k) => (recent.indexOf(k) < 0 ? 1e9 : recent.indexOf(k));
    candidates = [...ROTATION].sort((a, b) => age(b) - age(a));
  }
  candidates = [...new Set(candidates)].filter((k) => proofItems(k, items).length);
  if (!candidates.length) candidates = ROTATION.filter((k) => proofItems(k, items).length);
  // Not the same lead project as the last email when there is a good alternative; never three in a row.
  const last = recent[0];
  const thirdInRow = (k) => recent[0] === k && recent[1] === k;
  let primary = candidates.find((k) => k !== last) || candidates[0];
  if (thirdInRow(primary)) primary = candidates.find((k) => !thirdInRow(k)) || ROTATION.find((k) => !thirdInRow(k) && proofItems(k, items).length);
  const secondary = candidates.find((k) => k !== primary) || null;
  const field = top[0] || null;
  const reason = field
    ? `Looks like ${field.label}, so the email leads with the ${PROOFS[primary].label}${primary !== top[0].proofs[0] ? ` (the ${PROOFS[top[0].proofs[0]].label} led the last email)` : ''}.`
    : `No clear field; rotating projects, so the email leads with the ${PROOFS[primary].label}.`;
  return {
    primary, secondary, field: field?.key || null, reason,
    items: [...proofItems(primary, items), ...(secondary ? proofItems(secondary, items).slice(0, 1) : [])],
  };
}

// The rule: the email leads with the chosen project and does not bring in the others (by name or by their numbers).
export function proofIssues(text, choice, items) {
  if (!choice?.primary) return [];
  const issues = [];
  const body = String(text || '');
  const p = PROOFS[choice.primary];
  if (!p.mention.test(body)) issues.push({ rule: 'proof', detail: `The email must use the ${p.label} as its main example` });
  const chosen = [choice.primary, choice.secondary].filter(Boolean);
  const chosenText = chosen.flatMap((k) => proofItems(k, items).map((i) => `${i.where} ${i.text}`)).join('\n');
  const allowedNums = new Set(['15', ...chosen.flatMap((k) => proofItems(k, items).flatMap((i) => numbersIn(i.text)))]);
  for (const [key, other] of Object.entries(PROOFS)) {
    if (chosen.includes(key)) continue;
    if (other.name.test(body) && !other.name.test(chosenText)) {
      issues.push({ rule: 'proof', detail: `Mentions the ${other.label}; use only the ${chosen.map((k) => PROOFS[k].label).join(' and ')}` });
      continue;
    }
    // Only distinctive numbers (3+ digits, like 1,832 or 5,000): small ones such as 4 are too common to attribute.
    const nums = proofItems(key, items).flatMap((i) => numbersIn(i.text)).filter((n) => n.replace(/\D/g, '').length >= 3 && !allowedNums.has(n));
    const used = nums.find((n) => numbersIn(body).includes(n));
    if (used) issues.push({ rule: 'proof', detail: `Uses "${used}" from the ${other.label}; use only the ${chosen.map((k) => PROOFS[k].label).join(' and ')}` });
  }
  return issues;
}
