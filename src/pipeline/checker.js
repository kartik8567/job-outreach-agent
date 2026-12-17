// Fact checker. Two layers:
//  1. Deterministic grounding in code: numbers and technologies in first-person sentences must appear in
//     profile.json; in other sentences they must appear in the sourced brief or the profile.
//  2. Only when layer 1 and the writing rules pass: an LLM pass lists every claim; code then verifies each one: company claims must cite a URL that is in
//     the brief, candidate claims must quote text that really is in profile.json.
import { providers } from '../providers/index.js';
import { recordUsage } from '../lib/store.js';
import { loadProfile, profileStrings } from '../lib/profile.js';
import { CHECKER_SYSTEM, CHECKER_SCHEMA } from './prompts.js';
import { numbersIn, techIn, sentences, isFirstPerson, norm } from './rules.js';
import { cleanUrl } from './research.js';

export function briefFacts(brief) {
  return [
    brief.what_they_build, brief.who_for,
    ...(brief.recent || []),
    ...(brief.tech_stack || []).map((t) => ({ text: t.name, source_url: t.source_url })),
    ...(brief.hooks || []).map((h) => ({ text: h.company_fact, source_url: h.source_url })),
    ...(brief.people || []).map((p) => ({ text: `${p.name}, ${p.role}`, source_url: p.source_url })),
  ].filter((f) => f && f.text);
}

export function briefSourceSet(brief) {
  return new Set(briefFacts(brief).map((f) => cleanUrl(f.source_url)));
}

// Deterministic layer. `extraText` = job post title etc. that the email may legitimately mention.
export function groundingIssues({ text, brief, profile, companyName = '', extraText = '' }) {
  const pText = profileStrings(profile).join('\n');
  const bText = briefFacts(brief).map((f) => `${f.text} ${f.date || ''}`).join('\n') + `\n${extraText}`;
  const pNums = new Set(numbersIn(pText));
  const bNums = new Set(numbersIn(bText));
  const pTech = new Set(techIn(pText));
  const bTech = new Set([...techIn(bText), ...(brief.tech_stack || []).map((t) => t.name.toLowerCase())]);
  const ALWAYS_OK = new Set(['15']); // "a 15-minute call"
  const issues = [];
  const body = text.split('\n').filter((l) => !/^\s*(hi|hello|dear)\b/i.test(l)).join('\n');
  for (const s of sentences(body)) {
    const aboutThem = !isFirstPerson(s) || /\b(you|your|you're|they|their)\b/i.test(s) || (companyName && s.toLowerCase().includes(companyName.toLowerCase()));
    for (const n of numbersIn(s)) {
      if (ALWAYS_OK.has(n) || pNums.has(n) || (aboutThem && bNums.has(n))) continue;
      issues.push({ rule: 'unsupported_number', detail: `"${n}" in "${s}" is not in ${aboutThem ? 'the brief or the resume' : 'the resume'}` });
    }
    for (const t of techIn(s)) {
      if (pTech.has(t) || (aboutThem && bTech.has(t))) continue;
      issues.push({ rule: 'unsupported_tech', detail: `"${t}" in "${s}" is not in ${aboutThem ? 'the brief or the resume' : 'the resume'}` });
    }
  }
  return issues;
}

function inProfile(evidence, pStrings) {
  const e = norm(evidence);
  if (e.length < 8) return false;
  const all = norm(pStrings.join(' \n '));
  if (all.includes(e)) return true;
  // Allow light trimming of the quote: 90% of its words must appear, in order, inside one profile string.
  const words = e.split(' ');
  return pStrings.some((p) => {
    const n = norm(p);
    let hit = 0;
    let pos = 0;
    for (const w of words) {
      const i = n.indexOf(w, pos);
      if (i >= 0) { hit++; pos = i + w.length; }
    }
    return hit / words.length >= 0.9;
  });
}

// rulesPassed: result of the writing rules (rules.js). The paid LLM pass runs only when every code check passed;
// a draft that code already rejects will be regenerated anyway, so paying to check it would be wasted.
export async function checkEmail({ companyId, company, brief, subject, text, writerClaims = [], jobPost = null, model, rulesPassed = true }) {
  const { llm } = await providers();
  const profile = loadProfile();
  const pStrings = profileStrings(profile);
  const sources = briefSourceSet(brief);
  const issues = groundingIssues({ text: `${subject}.\n${text}`, brief, profile, companyName: company.name, extraText: jobPost?.title || '' });

  for (const c of writerClaims) {
    if (!sources.has(cleanUrl(c.source_url))) issues.push({ rule: 'company_claim_source', detail: `Writer cited a URL that is not in the brief for: "${c.claim}"` });
  }

  if (issues.length || !rulesPassed) {
    return { passed: false, issues, claims: [], model, llm_skipped: true, checked_at: new Date().toISOString() };
  }

  const facts = briefFacts(brief).map((f) => `- ${f.text}${f.date ? ` (${f.date})` : ''} [${f.source_url}]`).join('\n');
  const out = await llm.run('check_email', {
    model, system: CHECKER_SYSTEM, schema: CHECKER_SCHEMA, effort: 'low',
    prompt: `Company: ${company.name}\n\nResearch brief (facts with sources):\n${facts}\n\nResume (profile.json):\n${JSON.stringify({ summary: profile.summary, skills: profile.skills, experience: profile.experience, projects: profile.projects, education: profile.education, achievements: profile.achievements })}\n\nEmail subject: ${subject}\nEmail body:\n${text}`,
    input: { body: text, brief, profileTexts: pStrings },
  });
  await recordUsage({ companyId, stage: 'checker', model, ...out.usage });

  const claims = (out.json?.claims || []).map((c) => {
    let verified = !!c.supported;
    let why = c.supported ? null : (c.note || 'checker marked it unsupported');
    if (c.about === 'company') {
      if (!c.source_url || !sources.has(cleanUrl(c.source_url))) { verified = false; why = why || 'no source URL from the brief'; }
    } else if (!c.evidence || !inProfile(c.evidence, pStrings)) {
      verified = false; why = why || 'quoted evidence is not in profile.json';
    }
    return { ...c, verified, why };
  });
  for (const c of claims) if (!c.verified) issues.push({ rule: c.about === 'company' ? 'unsupported_company_claim' : 'unsupported_candidate_claim', detail: `"${c.claim}": ${c.why}` });

  return { passed: issues.length === 0, issues, claims, model, checked_at: new Date().toISOString() };
}
