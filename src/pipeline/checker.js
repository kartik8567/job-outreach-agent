// Fact checker. Two layers:
//  1. Deterministic grounding in code: numbers and technologies in clauses about the sender ("I built", "my", "cutting
//     ...") must appear in profile.json; in clauses about the company they must appear in the sourced brief or the profile.
//  2. Only when layer 1 and the writing rules pass: an LLM pass lists every claim and marks it fact or opinion. Opinions
//     (interest, comfort, fit, the ask) are not judged. Code then verifies each fact: company facts must cite a URL that
//     is in the brief; candidate facts must quote text that really is in profile.json, and may only name technologies
//     and numbers that are in the resume entry they quote.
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

// Clauses of a sentence and who each one is about. A clause is about the sender when it has I / my / me, or when it
// carries on from a clause about him ("..., cutting 1,832 records to 903", or a short list item "..., Rust"). Everything else ("A 30 kg payload and a
// 30 km range ...") is about the company. A sender clause that also names them ("I read that your team ...") may use
// their numbers too.
const CONTINUES = /^(which|that|who|and|then|so|to|while|with|\w+ing)\b/i;
export function clausesOf(sentence, companyName = '') {
  const parts = String(sentence).split(/[,;:]\s+|\s+(?=(?:and|but|while|so|which)\s)/i).map((x) => x.trim()).filter(Boolean);
  const out = [];
  for (const text of parts) {
    const prev = out.at(-1);
    const sender = isFirstPerson(text) || (!!prev?.sender && (CONTINUES.test(text) || text.split(/\s+/).length <= 4) && !/\b(you|your|they|their|its)\b/i.test(text));
    const namesThem = /\b(you|your|you're|they|their)\b/i.test(text) || (!!companyName && text.toLowerCase().includes(companyName.toLowerCase()));
    out.push({ text, sender, aboutThem: !sender || namesThem });
  }
  return out;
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
    for (const { text: c, aboutThem } of clausesOf(s, companyName)) {
      // "his first 30 days" is a plan, not a claim.
      for (const n of numbersIn(c.replace(/\b(first|next) 30 days\b/gi, '$1 days'))) {
        if (ALWAYS_OK.has(n) || pNums.has(n) || (aboutThem && bNums.has(n))) continue;
        issues.push({ rule: 'unsupported_number', detail: `"${n}" in "${s}" is not in ${aboutThem ? 'the brief or the resume' : 'the resume'}` });
      }
      // "I'm comfortable picking up Go": an honest offer to learn, not a claim of experience.
      const learning = /\b(pick(?:ing)? (?:it )?up|learn(?:ing)?|ramp(?:ing)? up on|new to)\b/i.test(c);
      for (const t of techIn(c)) {
        if (pTech.has(t) || (aboutThem && bTech.has(t)) || learning) continue;
        issues.push({ rule: 'unsupported_tech', detail: `"${t}" in "${s}" is not in ${aboutThem ? 'the brief or the resume' : 'the resume'}` });
      }
    }
  }
  return issues;
}

const STOPWORDS = new Set('a an the and or of to in for on at with from by is are was as it its this that his my i'.split(' '));
const tokens = (s) => norm(s).replace(/[.]+(\s|$)/g, '$1').split(' ').filter(Boolean);
const TECH_ALIAS = { postgres: 'postgresql', nodejs: 'node.js', nextjs: 'next.js', golang: 'go', k8s: 'kubernetes', 'google cloud': 'gcp' };
const techSet = (text) => new Set(techIn(text).map((t) => TECH_ALIAS[t] || t));

// Every word of `needle` (stopwords aside) appears in `hay` in the same order.
function inOrder(needle, hay, share = 1) {
  const want = tokens(needle).filter((w) => !STOPWORDS.has(w));
  if (!want.length) return false;
  const have = tokens(hay);
  let hit = 0;
  let pos = 0;
  for (const w of want) {
    const i = have.indexOf(w, pos);
    if (i >= 0) { hit++; pos = i + 1; }
  }
  return hit / want.length >= share;
}

// The resume split into entries (one per job, project, education, skills ...), so a quote can be traced to the entry
// it came from.
export function profileUnits(profile) {
  const units = [];
  for (const e of profile.experience || []) units.push(profileStrings(e).filter((x) => !['company', 'dates', 'title', 'location', 'bullets'].includes(x)));
  for (const pr of profile.projects || []) units.push(profileStrings(pr).filter((x) => !['name', 'stack', 'bullets'].includes(x)));
  for (const k of Object.keys(profile).filter((k) => !['experience', 'projects', 'contact', 'source'].includes(k) && !k.startsWith('_'))) {
    units.push(profileStrings({ [k]: profile[k] }));
  }
  return units.filter((u) => u.length);
}

// The model's evidence, cut into the pieces it quoted: quoted parts if any, else parts separated by | ; or new lines,
// then sentences. "RAG AI Chatbot project: ..." style labels are tried with and without the label.
function evidenceSegments(evidence) {
  const s = String(evidence || '');
  const quoted = [...s.matchAll(/["“]([^"”]{4,})["”]/g)].map((m) => m[1]);
  return (quoted.length ? quoted : s.split(/\s*[|;\n]\s*/))
    .flatMap((x) => x.split(/(?<=[.!?])\s+(?=[A-Z])/))
    .map((x) => x.trim().replace(/[.,;:]+$/, ''))
    .filter((x) => norm(x).length >= 4);
}

function segmentFound(seg, all, pStrings, units) {
  const n = tokens(seg).join(' ');
  if (n.length >= 4 && ` ${all} `.includes(` ${n} `)) return true;
  if (pStrings.some((p) => inOrder(seg, p, 0.9))) return true;
  return units.some((u) => inOrder(seg, u.join(' \n '), 1));
}

// Is the quoted evidence really in profile.json? Returns the resume entries it came from, or null.
export function matchEvidence(evidence, profile) {
  const pStrings = profileStrings(profile);
  const units = profileUnits(profile);
  const all = tokens(pStrings.join(' \n ')).join(' ');
  const segs = evidenceSegments(evidence);
  if (segs.reduce((n, x) => n + norm(x).length, 0) < 8) return null;
  for (const seg of segs) {
    if (segmentFound(seg, all, pStrings, units)) continue;
    const unlabeled = seg.replace(/^[^:"“]{1,40}:\s+/, '');
    if (unlabeled !== seg && segmentFound(unlabeled, all, pStrings, units)) continue;
    const parts = unlabeled.split(/,\s+/).filter((x) => norm(x).length >= 4);
    if (parts.length > 1 && parts.every((x) => segmentFound(x, all, pStrings, units))) continue;
    return null;
  }
  const from = units.filter((u) => segs.some((seg) => {
    const text = u.join(' \n ');
    const t = tokens(text).join(' ');
    const bare = seg.replace(/^[^:"“]{1,40}:\s+/, '');
    const has = (y) => { const n = tokens(y).join(' '); return n.length >= 4 && ` ${t} `.includes(` ${n} `); };
    return [seg, bare].some((x) => {
      const pieces = x.split(/,\s+/).filter((y) => norm(y).length >= 4);
      return has(x) || inOrder(x, text, 1) || (pieces.length > 0 && pieces.every(has));
    });
  }));
  return { units: from };
}

// A candidate fact may only name technologies and numbers that are in the resume entry its evidence came from:
// "built Sales Desk on TypeScript" fails when the Sales Desk project's stack has no TypeScript.
function outsideEntry(claim, units) {
  if (!units.length) return [];
  const text = units.map((u) => u.join(' \n ')).join('\n');
  const techs = techSet(text);
  const nums = new Set(numbersIn(text));
  return [
    ...[...techSet(claim)].filter((t) => !techs.has(t)),
    ...numbersIn(claim).filter((n) => n !== '15' && !nums.has(n)),
  ];
}

// The year the sender's degree ends (from the resume), for "fresher" / "recent graduate" claims.
function graduationYear(profile) {
  const years = profileStrings({ education: profile.education }).flatMap((x) => String(x).match(/\b(19|20)\d{2}\b/g) || []).map(Number);
  return years.length ? Math.max(...years) : null;
}

const FRESHER = /\b(fresher|fresh graduate|recent(?:ly)? graduate[ds]?|new grad(?:uate)?|graduat(?:e|ed|es|ing)(?: in)? (?:19|20)\d{2}|early[- ]career|entry[- ]level|final[- ]year)\b/i;
// Subjective wording: interest, enthusiasm, comfort, familiarity, fit. Not checkable, so not judged.
const OPINION_WORDS = /\b(comfortable|familiar|excit(?:ed|ing)|enjoy(?:s|ed)?|lov(?:e|es|ed)|keen|eager|interest(?:ed|ing)|curious|passionate|wants? to|would (?:like|love)|hopes?|believes?|thinks?|feels?|good fit|fits?|closest|impressed|admires?|drawn to|appeals?|resonat(?:es|ed)|motivat(?:ed|es)|kind of (?:product|work|problem))\b/i;
// The ask and the context of the email.
const CONTEXT = /\b(resume (?:is )?attached|is an? (?:[\w-]+ ){0,4}candidate|candidate for|attache[sd] (?:his |a |the )?resume|applying for|reaching out|asks? (?:for|to|about)|(?:would like|wants?|hopes?) to (?:join|talk|chat)|requests? a (?:call|chat)|15-minute call)\b/i;
// The role named in the ask ("join the team as a Software Engineer, Backend (Node.js)") is the job title, not a
// claim that he knows the technology in it.
const ASKED_ROLE = /\b(join\w*|apply\w*|consider\w*)\b[^.;]*?\b(?:as an?|for (?:the|a|an))\s+[^.;]*?(?=,\s+(?:and|having|which|where|since|because|after|with|i|my)\b|[.;]|$)/gi;
const ROUND_CLAIM = /\b(round|raised|raises|funding|pre-seed|seed|series [a-f])\b/i;
// Wording that states a checkable fact whatever the checker labels it. About the company: launches, funding, open
// roles. About the sender: things he built, led or studied.
const COMPANY_FACT = /\b(raised|raises|funding|round|series|seed|launch(?:ed|es)?|releas(?:ed|es)|announc(?:ed|es)|acquired|hiring|hires|opening|job|role|position|customers?|clients?|founded|headquartered|shipped|revenue|valuation|investors?|backed by|led by|partner(?:ed|ship))\b/i;
const CANDIDATE_FACT = /\b(built|led|worked (?:at|on|with)|interned|employed|degree|graduat\w*|awards?|won|certified|shipped|deployed|designed|developed|created|published)\b/i;

// A claim is an opinion (not judged) when the checker says so or its wording is subjective, unless it names a number,
// names a technology as something the sender has or did, or states a hard fact with no subjective wording.
// (Technologies in sentences about the company are already checked against the brief by groundingIssues.)
const SUGGESTION = /\?\s*$|^\s*(one thought|do you already|have you (thought|considered)|would it help|if not)\b|\b(suggests?|suggestion|proposes?|proposal|offers? to (help|build|start|ask|introduce|check|connect|send|share)|(?:the sender|he|i) (?:thinks|believes|feels|finds)\b|an idea|the idea of|asks whether|asks if|wonders whether|could start on|would love to help build|usually (hit|run into|struggle)|in (my|the) first 30 days|first 30 days)\b|^\s*p\.s\./i;
const OFFER = /\b(offers? to|will|'ll|would be (?:glad|happy) to|is (?:glad|happy) to)\s+(?:\w+\s+){0,2}?(ask|introduce|check|connect|send|share|let)\b/i;
export function isOpinionClaim(c) {
  const t = String(c.claim || '');
  const hard = t.replace(ASKED_ROLE, '$1').replace(/\b(first|next) 30 days\b/gi, '$1 days');
  // An offer to do something later ("offers to ask the team at 360 Digital Transformation") states nothing checkable,
  // even when a name in it has a number.
  if (OFFER.test(t) && !/\b(built|made|wrote|shipped|worked|used|led)\b/i.test(t)) return true;
  if (numbersIn(hard).some((n) => n !== '15')) return false;
  // An idea or a question to them is not a claim (its factual premise is listed separately by the checker).
  if (SUGGESTION.test(t) && !/\b(i|he|the sender) (built|made|wrote|shipped|worked|used|led)\b/i.test(t)) return true;
  if (c.about !== 'company' && techIn(hard).length) return false;
  if (CONTEXT.test(t)) return true;
  const hardFact = (c.about === 'company' ? COMPANY_FACT : CANDIDATE_FACT).test(t);
  const subjective = OPINION_WORDS.test(t);
  if (c.kind === 'opinion') return !hardFact || subjective;
  return subjective && (c.about === 'candidate' || !hardFact);
}

// "The sender is a fresher" is supported when the resume's degree ends this year or last year.
function fresherSupported(c, profile, now = new Date()) {
  const t = String(c.claim || '');
  if (c.about !== 'candidate' || !FRESHER.test(t) || techIn(t).length) return false;
  const year = graduationYear(profile);
  if (!year || year < now.getFullYear() - 1) return false;
  return numbersIn(t).every((n) => Number(n) === year);
}

// rulesPassed: result of the writing rules (rules.js). The paid LLM pass runs only when every code check passed;
// a draft that code already rejects will be regenerated anyway, so paying to check it would be wasted.
export async function checkEmail({ companyId, company, brief, subject, text, writerClaims = [], jobPost = null, model, rulesPassed = true, maxTokens, stage = 'checker', onUsage = null }) {
  const { llm } = await providers();
  const profile = loadProfile();
  const pStrings = profileStrings(profile);
  const sources = briefSourceSet(brief);
  // The job post the email answers is a source too: the role title in the email comes from it.
  if (jobPost?.url) sources.add(cleanUrl(jobPost.url));
  const issues = groundingIssues({ text: `${subject}.\n${text}`, brief, profile, companyName: company.name, extraText: jobPost?.title || '' });

  for (const c of writerClaims) {
    if (!sources.has(cleanUrl(c.source_url))) issues.push({ rule: 'company_claim_source', detail: `Writer cited a URL that is not in the brief for: "${c.claim}"` });
  }

  if (issues.length || !rulesPassed) {
    return { passed: false, issues, claims: [], model, llm_skipped: true, checked_at: new Date().toISOString() };
  }

  const facts = [
    ...briefFacts(brief).map((f) => `- ${f.text}${f.date ? ` (${f.date})` : ''} [${f.source_url}]`),
    ...(jobPost?.url ? [`- Job post title: ${jobPost.title} [${jobPost.url}]`] : []),
  ].join('\n');
  const out = await llm.run('check_email', {
    model, system: CHECKER_SYSTEM, schema: CHECKER_SCHEMA, effort: 'low', ...(maxTokens ? { maxTokens } : {}),
    prompt: `Company: ${company.name}\n\nResearch brief (facts with sources):\n${facts}\n\nResume (profile.json):\n${JSON.stringify({ summary: profile.summary, skills: profile.skills, experience: profile.experience, projects: profile.projects, education: profile.education, achievements: profile.achievements })}\n\nEmail subject: ${subject}\nEmail body:\n${text}`,
    input: { body: text, brief, profileTexts: pStrings },
  });
  await recordUsage({ companyId, stage, model, ...out.usage });
  if (onUsage) onUsage(out.usage);

  const { claims, opinions } = verifyClaims(out.json?.claims || [], { profile, sources, fundingUrl: company.funding?.url || null });
  for (const c of claims) if (!c.verified) issues.push({ rule: c.about === 'company' ? 'unsupported_company_claim' : 'unsupported_candidate_claim', detail: `"${c.claim}": ${c.why}` });

  return { passed: issues.length === 0, issues, claims, opinions, model, checked_at: new Date().toISOString() };
}

// The checker's claims, verified in code. Only facts are verified; opinions (interest, comfort, fit, the ask) are kept
// for the record and never flag the email. `sources`: the brief's source URLs (briefSourceSet).
// `fundingUrl`: the funded-track article. A supported claim about the round with no URL (the model often skips the
// long news links) is tied to it, but only when that article is one of the brief's sources.
export function verifyClaims(rawClaims, { profile, sources, fundingUrl = null, now = new Date() }) {
  const roundUrl = fundingUrl && sources.has(cleanUrl(fundingUrl)) ? fundingUrl : null;
  const claims = [];
  const opinions = [];
  for (let c of rawClaims) {
    if (isOpinionClaim(c)) { opinions.push({ ...c, kind: 'opinion' }); continue; }
    let verified = !!c.supported;
    let why = c.supported ? null : (c.note || 'checker marked it unsupported');
    if (c.about === 'company') {
      if (c.supported && !c.source_url && roundUrl && ROUND_CLAIM.test(String(c.claim || ''))) c = { ...c, source_url: roundUrl };
      if (!c.source_url || !sources.has(cleanUrl(c.source_url))) { verified = false; why = why || 'no source URL from the brief'; }
    } else if (fresherSupported(c, profile, now)) {
      verified = true; why = null;
    } else {
      const m = c.evidence ? matchEvidence(c.evidence, profile) : null;
      if (!m) { verified = false; why = why || 'quoted evidence is not in profile.json'; } else {
        // Employer names are not claims about numbers ("360 Digital Transformation").
        const claimText = (profile.experience || []).reduce((t, e) => (e.company ? t.split(e.company).join(' ') : t), String(c.claim || ''));
        const extra = outsideEntry(claimText, m.units);
        if (extra.length) { verified = false; why = why || `${extra.join(', ')} is not in the resume entry quoted as evidence`; }
      }
    }
    claims.push({ ...c, kind: 'fact', verified, why });
  }
  return { claims, opinions };
}

// Re-runs the code part of the fact check on a stored result (no model call, nothing written). Used when an
// email is shown, so a flag that an older version of these rules raised wrongly (an employer name read as a
// number, say) does not linger on an email nobody re-checks.
export function refreshStoredChecker(checker, { profile, sources, fundingUrl = null }) {
  if (!checker?.claims?.length) return checker;
  const raw = checker.claims.map(({ verified, why, ...c }) => ({ ...c, note: c.note ?? (c.supported ? null : why) }));
  const { claims, opinions } = verifyClaims(raw, { profile, sources, fundingUrl });
  const keep = (checker.issues || []).filter((i) => !/^unsupported_(company|candidate)_claim$/.test(i.rule));
  const issues = [...keep, ...claims.filter((c) => !c.verified).map((c) => ({ rule: c.about === 'company' ? 'unsupported_company_claim' : 'unsupported_candidate_claim', detail: `"${c.claim}": ${c.why}` }))];
  const changed = issues.length !== (checker.issues || []).length;
  return { ...checker, claims, opinions: [...(checker.opinions || []), ...opinions], issues, passed: checker.passed || (changed && issues.length === 0), refreshed: changed || undefined };
}
