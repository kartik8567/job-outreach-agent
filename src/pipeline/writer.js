// Stage 4: write the email. Facts about the company come from the sourced brief; facts about Kartik
// come only from profile.json. Every draft goes through the rules check and the fact checker; on failure
// it is regenerated once with the problems listed, and if it still fails it is flagged for review.
import { query } from '../db/pool.js';
import { providers } from '../providers/index.js';
import { getSettings, setStage, recordUsage, isSuppressed, logEvent } from '../lib/store.js';
import { loadProfile, profileItems, signature } from '../lib/profile.js';
import { chooseAngle, recentAngles, chooseExtras, recentExtras } from './angle.js';
import { config } from '../config.js';
import { checkRules, splitSignature, FUNDING_RE, openingOf, pickSubjectStyle, SUBJECT_STYLES, subjectShape, SUBJECT_TEMPLATE_TEXT, SUBJECT_SHAPE_WINDOW } from './rules.js';
import { chooseProof, proofIssues, PROOFS } from './proof.js';
import { fieldText } from '../resume/tailor.js';
import { checkEmail, briefFacts, groundingIssues } from './checker.js';
import { codeFix, attributionLines } from './freefix.js';
import { findContacted, contactedReason } from './contacted.js';
import { WRITER_SYSTEM, EMAIL_SCHEMA, FOLLOWUP_SYSTEM, FOLLOWUP_SCHEMA, styleExamplesBlock } from './prompts.js';

const SIGN_OFF = /^(thanks|thank you|best|regards|best regards|cheers|warm regards|kind regards),?\s*$/i;

const PS_LINE = /^\s*p\.?\s?s\.?[\s:,-]/i;

// Keeps the model's text up to its sign-off line, drops anything else after it (a name it should not have
// written), appends the real signature, and puts a P.S. line (wherever the model wrote it) after the signature.
export function assembleBody(modelBody, sig) {
  const all = String(modelBody || '').replace(/\r\n/g, '\n').trim().split('\n');
  const psAt = all.findIndex((l) => PS_LINE.test(l));
  const ps = psAt >= 0 ? all[psAt].trim().replace(/^p\.?\s?s\.?[\s:,-]*/i, 'P.S. ') : null;
  const lines = psAt >= 0 ? all.filter((_, i) => i !== psAt) : all;
  let end = -1;
  for (let i = lines.length - 1; i >= 0; i--) if (SIGN_OFF.test(lines[i].trim())) { end = i; break; }
  const kept = end >= 0 ? lines.slice(0, end + 1) : [...lines, '', 'Thanks,'];
  const main = kept.join('\n').replace(/[ \t]+$/gm, '').trim();
  const text = ps ? `${main}\n\n${ps}` : main;
  return { text, body: ps ? `${main}\n${sig}\n\n${ps}` : `${main}\n${sig}` };
}

// The word budget counts the plan line and the P.S.: with them on, the rest of the email is shorter.
export function lengthLine(extras = {}) {
  const parts = [extras.plan && 'the 30-day plan line', extras.ps && 'the P.S.'].filter(Boolean);
  if (!parts.length) return 'Length: aim for 110 to 130 words (hard limits 100 and 140). Count the words before you answer.';
  const base = parts.length === 2 ? '85 to 100' : '95 to 110';
  return `Length: without ${parts.join(' and ')} the email aims for ${base} words, so with ${parts.length === 2 ? 'them' : 'it'} the total stays between 100 and 140. Count the words before you answer; anything over 140 is cut in code (the P.S. first, then the plan line).`;
}

const withEmployer = (it, profile) => {
  const exp = /^exp(\d+)/.exec(it.id);
  return { ...it, employer: exp ? profile.experience[Number(exp[1])].company : null };
};

// The lead projects of the latest emails to other companies, newest first.
export async function recentProofs(companyId, limit = 3) {
  const { rows } = await query(
    `SELECT proof_key FROM emails WHERE kind='initial' AND company_id <> $1 AND proof_key IS NOT NULL ORDER BY updated_at DESC LIMIT $2`, [companyId, limit]);
  return rows.map((r) => r.proof_key);
}

export function pickItems(brief, items, profile) {
  const byId = new Map(items.map((i) => [i.id, i]));
  const chosen = [];
  for (const h of brief.hooks || []) {
    const it = byId.get(h.resume_item_id);
    if (it && !chosen.includes(it)) chosen.push(it);
  }
  // Fallback: strongest backend items from the most recent role and the Sales Desk / RAG projects.
  for (const id of ['exp0.3', 'exp0.0', 'proj0.0', 'proj1.0']) {
    if (chosen.length >= 3) break;
    const it = byId.get(id);
    if (it && !chosen.includes(it)) chosen.push(it);
  }
  return chosen.slice(0, 3).map((it) => withEmployer(it, profile));
}

// Funding news is only how a startup was found: those facts never reach the writer.
export function isFundingFact(f, company) {
  if (!f) return false;
  const url = company?.funding?.url;
  return (url && f.source_url === url) || FUNDING_RE.test(String(f.text || f.company_fact || ''));
}

export function writerBrief(brief, company) {
  const keep = (f) => !isFundingFact(f, company);
  return {
    ...brief,
    recent: (brief.recent || []).filter(keep),
    hooks: (brief.hooks || []).filter((h) => keep({ text: h.company_fact, source_url: h.source_url }) && !FUNDING_RE.test(h.hook || '')),
  };
}

const firstName = (name) => String(name || '').trim().split(/\s+/)[0] || null;

// "Hi Riya," when the address is a named person's own (a founder or anyone named), or when a company address
// is used and research named a founder; otherwise "Hi <Company> team,".
export function greetingFor(company, contact) {
  if (contact?.greet_name) return `Hi ${firstName(contact.greet_name)},`;
  if (contact?.name && contact.contact_type !== 'company') return `Hi ${firstName(contact.name)},`;
  return `Hi ${company.name} team,`;
}

// The last emails written for other companies: their openings and subjects must not be repeated.
export async function recentOpenings(companyId, limit = 20) {
  const { rows } = await query(
    `SELECT e.subject, e.body, c.name FROM emails e JOIN companies c ON c.id=e.company_id
     WHERE e.kind='initial' AND e.company_id <> $1 ORDER BY e.updated_at DESC LIMIT $2`, [companyId, limit]);
  return rows.map((r) => ({ subject: r.subject, opening: openingOf(r.body), names: [r.name] }));
}

async function loadContext(companyId) {
  const { rows: [company] } = await query('SELECT * FROM companies WHERE id=$1', [companyId]);
  if (!company) throw new Error(`Company ${companyId} not found`);
  const { rows: [rb] } = await query('SELECT brief FROM research_briefs WHERE company_id=$1', [companyId]);
  if (!rb) throw new Error('Research the company before writing');
  const { rows: [contact] } = await query('SELECT * FROM contacts WHERE company_id=$1 AND is_primary', [companyId]);
  const { rows: [jobPost] } = await query('SELECT url, title, location FROM job_posts WHERE company_id=$1 ORDER BY created_at LIMIT 1', [companyId]);
  return { company, brief: rb.brief, contact: contact || null, jobPost: jobPost || null };
}

// The approved example emails (as Kartik edited them), read from the DB; never the company being written to.
export async function styleExamples(companyId) {
  const ids = config.styleExampleEmailIds;
  if (!ids.length) return [];
  const { rows } = await query(
    `SELECT e.id, e.subject, e.body, e.angle, e.proof FROM emails e WHERE e.id = ANY($1::bigint[]) AND e.company_id <> $2 ORDER BY array_position($1::bigint[], e.id)`, [ids, companyId]);
  const sig = signature(loadProfile());
  return rows.slice(0, 2).map((r) => ({
    subject: r.subject,
    body: splitSignature(r.body, sig).trim(),
    angle: r.angle || r.proof?.angle || (/\b(one thought|do you already|if not, i'd love)\b/i.test(r.body) ? 'gap' : 'software_angle'),
  }));
}

/**
 * Writes (and by default stores) the first email for a company.
 * store: false returns the result without saving it (used for samples); contact: use this contact instead of the primary one;
 * maxTokens caps each model call's output so the worst-case cost is known in advance; canSpend(attempt) is asked before
 * each attempt (writer + checker) and can stop a rewrite that would go over a spend cap.
 */
export async function writeEmail(companyId, { force = false, store = true, contact: contactOverride = null, maxTokens, canSpend = null, replaceDraft = false } = {}) {
  const { llm } = await providers();
  const settings = await getSettings();
  const ctx = await loadContext(companyId);
  const { company, jobPost } = ctx;
  const contact = contactOverride || ctx.contact;
  const brief = writerBrief(ctx.brief, company);
  if (!contact) throw new Error('No public contact for this company; apply via the careers page');
  if (await isSuppressed(company.domain)) throw new Error(`${company.domain} is on the suppression list`);
  // Never a first email to a company already emailed (under this or another row).
  if (store) {
    const dup = await findContacted({ companyId, name: company.name, domain: company.domain, toEmail: contact.email, pending: true });
    if (dup) throw Object.assign(new Error(contactedReason(dup)), { code: 'duplicate' });
  }
  const { rows: [existing] } = await query(`SELECT * FROM emails WHERE company_id=$1 AND kind='initial'`, [companyId]);
  const draftOk = replaceDraft && existing?.status === 'drafted';
  if (store && existing && existing.status !== 'ready' && !draftOk) throw new Error('This email is already in Gmail or sent. Edit it in Gmail, or delete the draft and reset the company.');
  if (store && existing && existing.send_state && existing.send_state !== 'failed') throw new Error('This email is queued to send. Cancel the send first.');
  if (store && existing && !force) return existing;

  const profile = loadProfile();
  const allItems = profileItems(profile);
  const funded = company.track === 'funded';
  // The project the email leads with, chosen here by what they build (not by the model).
  const proof = chooseProof({ text: `${fieldText(brief)}\n${jobPost?.title || ''}`, recent: await recentProofs(companyId), items: allItems });
  const items = proof.items.length ? proof.items.map((it) => withEmployer(it, profile)) : pickItems(brief, allItems, profile);
  const itemIds = new Set(items.map((i) => i.id));
  const role = funded ? 'backend / full-stack engineer' : (jobPost?.title || settings.targetRoles[0]);
  const sig = signature(profile);
  const model = settings.models.writer;
  const greeting = greetingFor(company, contact);
  const recent = await recentOpenings(companyId);
  const subjectStyle = pickSubjectStyle(recent.map((r) => r.subject));
  const angle = chooseAngle({ brief, recent: await recentAngles(companyId) });
  const extras = chooseExtras(await recentExtras(companyId));
  const examples = await styleExamples(companyId);
  const shapes = [...new Set(recent.slice(0, SUBJECT_SHAPE_WINDOW).map((r) => subjectShape(r.subject)).filter((x) => x.split(' ').length > 2))];
  const facts = briefFacts(brief).map((f) => `- ${f.text}${f.date ? ` (${f.date})` : ''} [source: ${f.source_url}]`).join('\n');
  const who = contact.contact_type === 'founder'
    ? `${contact.name}${contact.role ? `, ${contact.role}` : ''} (their own published address)`
    : `${contact.email}${contact.name ? `, ${contact.name}` : ''}${contact.role ? `, ${contact.role}` : ''}`;
  const basePrompt = [
    `Company: ${company.name} (${company.website})`,
    `Writing to: ${who}`,
    `Greeting line (use exactly): ${greeting}`,
    funded
      ? `Track: funded. There is no job post: he asks to join the engineering team as a ${role}. Do not mention funding.`
      : `Role: ${role}${jobPost ? ` (job post: "${jobPost.title}", ${jobPost.url})` : ' (no specific job post)'}`,
    '', 'Research brief. These are the ONLY facts about the company you may use (each has a source URL; cite it for each one you use). Do not add any other name, number, product or detail about them, even one you believe is true:', facts,
    '', 'Suggested hooks:', ...(brief.hooks || []).filter((h) => !h.resume_item_id || itemIds.has(h.resume_item_id)).map((h) => `- ${h.hook}`),
    '', `Main example (required): the ${PROOFS[proof.primary].label}. Build the second paragraph around it, with its real number if it has one.`,
    proof.secondary ? `Optional second example, one short clause at most: the ${PROOFS[proof.secondary].label}.` : '',
    'Do not mention any other project of his, or numbers from other projects.',
    'Resume items you may use (only these facts about the candidate):',
    ...items.map((i) => `- [${i.id}] ${i.where}: ${i.text}`),
    '', 'Where each achievement comes from. Keep every detail with its own job or project; never move a project\'s detail (its stack, features or numbers) to a job, or a job\'s to a project. For a project write "in my <name> project", for a job "at <company>":',
    ...attributionLines(profile),
    '', `Candidate skills (resume): ${Object.values(profile.skills).flat().join(', ')}`,
    ...(recent.length ? ['', 'Recent emails opened like this and used these subjects; do not reuse either:',
      ...recent.slice(0, 8).map((r) => `- "${r.opening.slice(0, 120)}" / subject "${r.subject}"`)] : []),
    '', angle.angle === 'gap'
      ? `Problem angle: QUESTION. Ask one honest "Do you already ...?" question built on this sourced fact: "${angle.basis.text}" [source: ${angle.basis.source_url}], then show how his main example solved the same kind of problem, with its number. Never criticism.`
      : 'Problem angle: PATTERN. Name a problem teams building what they build usually hit as they grow (a general pattern, not a claim about them), then show how his main example solved the same kind of problem, with its number.',
    `Mini plan: ${extras.plan ? 'yes (one line: what he would build or fix in his first 30 days, tied to the problem above)' : 'no'}.`,
    `P.S.: ${extras.ps ? 'yes (one line after the sign-off: a small, specific idea for them, no link)' : 'no'}.`,
    '', `Subject style for this email: ${SUBJECT_STYLES[subjectStyle]}.`,
    `Subject patterns you must not use (X = any name or noun): ${[SUBJECT_TEMPLATE_TEXT, ...shapes.map((x) => `"${x}"`)].join('; ')}.`,
    '', lengthLine(extras),
  ].filter((l, i, a) => l !== '' || a[i - 1] !== '').join('\n');

  let attempt = 0;
  let feedback = '';
  let result;
  while (attempt < 2) {
    if (canSpend && !(await canSpend(attempt + 1))) {
      if (!result) throw new Error('Spend cap reached before writing');
      result.checker = { ...result.checker, rewrite_skipped: 'spend cap' };
      break;
    }
    attempt++;
    const out = await llm.run('write_email', {
      model, system: WRITER_SYSTEM + styleExamplesBlock(examples), schema: EMAIL_SCHEMA, effort: 'medium', ...(maxTokens ? { maxTokens } : {}),
      prompt: feedback ? `${basePrompt}\n\nYour previous draft failed these checks. Fix every one:\n${feedback}` : basePrompt,
      input: { company, brief, items, jobPost: funded ? null : jobPost, contact, role, attempt, feedback, track: company.track || 'job', greeting, recent, proof, subjectStyle, angle: angle.angle, angleBasis: angle.basis, plan: extras.plan, ps: extras.ps },
    });
    await recordUsage({ companyId, stage: 'writer', model, ...out.usage });
    // Free fixes in code first (signature, links, dashes, length, attribution, unsourced company details ...).
    const fixed = codeFix({
      subject: String(out.json.subject || '').trim(), body: assembleBody(out.json.body, sig).body, signature: sig, track: company.track || 'job',
      greeting, recent, names: [company.name], brief, profile, companyName: company.name, extraText: funded ? '' : (jobPost?.title || ''),
    });
    const { subject, body } = fixed;
    const text = splitSignature(body, sig);
    const rules = fixed.rules;
    rules.issues.push(...proofIssues(text, proof, allItems));
    rules.passed = rules.issues.length === 0;
    const checker = await checkEmail({
      companyId, company, brief, subject, text, writerClaims: out.json.company_claims || [], jobPost: funded ? null : jobPost, model: settings.models.checker, rulesPassed: rules.passed, maxTokens,
    });
    result = { subject, body, rules, checker: fixed.changes.length ? { ...checker, free_fixes: fixed.changes } : checker, model: out.model || model };
    if (rules.passed && checker.passed) break;
    feedback = [...rules.issues, ...checker.issues].map((i) => `- ${i.detail}`).join('\n');
    if (store) await logEvent(companyId, 'email_regenerate', { attempt, issues: rules.issues.length + checker.issues.length });
  }

  const needsReview = !(result.rules.passed && result.checker.passed);
  const checkerOut = { ...result.checker, attempts: attempt };
  const proofOut = { primary: proof.primary, secondary: proof.secondary, field: proof.field, reason: proof.reason, subject_style: subjectStyle, angle: angle.angle, angle_why: angle.why, plan: extras.plan, ps: extras.ps };
  if (!store) return { ...result, checker: checkerOut, needs_review: needsReview, attempts: attempt, to_email: contact.email, greeting, contact, proof: proofOut, angle: angle.angle };
  const { rows: [email] } = await query(
    `INSERT INTO emails(company_id, kind, to_email, subject, body, model, rules, checker, needs_review, proof_key, proof, angle)
     VALUES ($1,'initial',$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
     ON CONFLICT (company_id, kind) WHERE kind IN ('initial','followup') DO UPDATE SET to_email=EXCLUDED.to_email, subject=EXCLUDED.subject, body=EXCLUDED.body,
       model=EXCLUDED.model, rules=EXCLUDED.rules, checker=EXCLUDED.checker, needs_review=EXCLUDED.needs_review,
       proof_key=EXCLUDED.proof_key, proof=EXCLUDED.proof, angle=EXCLUDED.angle,
       send_state=NULL, send_requested_at=NULL, send_scheduled_at=NULL, send_error=NULL,
       version=emails.version+1, updated_at=now(), reviewed_at=NULL,
       status = CASE WHEN $12 AND emails.status = 'drafted' THEN 'ready' ELSE emails.status END,
       stale_gmail_draft = CASE WHEN $12 AND emails.status = 'drafted' AND emails.gmail_draft_id IS NOT NULL
         THEN jsonb_build_object('id', emails.gmail_draft_id, 'subject', emails.subject, 'replaced_at', now()) ELSE emails.stale_gmail_draft END,
       gmail_draft_id = CASE WHEN $12 AND emails.status = 'drafted' THEN NULL ELSE emails.gmail_draft_id END,
       drafted_at = CASE WHEN $12 AND emails.status = 'drafted' THEN NULL ELSE emails.drafted_at END
     RETURNING *`,
    [companyId, contact.email, result.subject, result.body, result.model, result.rules, checkerOut, needsReview, proof.primary, proofOut, angle.angle, !!draftOk],
  );
  await setStage(companyId, 'email_ready', { needs_review: needsReview, attempts: attempt });
  return email;
}

// Kartik edited the email on the company page: re-run the code rules (no LLM cost) and store.
export async function saveEditedEmail(emailId, { subject, body }) {
  const { rows: [e] } = await query('SELECT * FROM emails WHERE id=$1', [emailId]);
  if (!e) throw Object.assign(new Error('Email not found'), { status: 404 });
  if (e.status === 'drafted') throw Object.assign(new Error('This email is already a draft in your Gmail. Edit it there; Send sends it as it is in Gmail.'), { status: 409 });
  if (e.status !== 'ready') throw Object.assign(new Error('This email was already sent, so it cannot be edited'), { status: 409 });
  if (e.send_state === 'queued' || e.send_state === 'sending') throw Object.assign(new Error('This email is queued to send. Cancel the send before editing.'), { status: 409 });
  const sig = signature(loadProfile());
  const { rows: [co] } = await query('SELECT track FROM companies WHERE id=$1', [e.company_id]);
  const { rows: [rp] } = e.reply_id ? await query('SELECT kind FROM replies WHERE id=$1', [e.reply_id]) : { rows: [] };
  const rules = checkRules({ subject, body, signature: sig, kind: e.kind, track: co?.track || 'job', replyKind: rp?.kind || null });
  const { rows: [out] } = await query(
    `UPDATE emails SET subject=$2, body=$3, rules=$4, needs_review=$5, checker = COALESCE(checker, '{}'::jsonb) || '{"edited_by_user": true}'::jsonb, updated_at=now()
     WHERE id=$1 RETURNING *`,
    [emailId, subject, body, rules, !rules.passed || !(e.checker?.passed)],
  );
  return out;
}

// Runs the rules and the fact checker again on an unsent email as it is now (no rewrite, the body is never changed)
// and updates the stored result and the review flag. One checker call, recorded in api_usage like any other.
export async function recheckEmail(emailId, { maxTokens } = {}) {
  const { rows: [e] } = await query('SELECT * FROM emails WHERE id=$1', [emailId]);
  if (!e) throw new Error(`Email ${emailId} not found`);
  if (e.kind !== 'initial' || e.status !== 'ready') throw new Error(`Email ${emailId} is not an unsent first email`);
  const settings = await getSettings();
  const ctx = await loadContext(e.company_id);
  const { company, jobPost } = ctx;
  const brief = ctx.brief;
  const sig = signature(loadProfile());
  const { text } = assembleBody(e.body.endsWith(`\n${sig}`) ? e.body.slice(0, -sig.length - 1) : e.body, sig);
  const funded = company.track === 'funded';
  const rules = checkRules({ subject: e.subject, body: e.body, signature: sig, kind: e.kind, track: company.track || 'job' });
  const checker = await checkEmail({
    companyId: e.company_id, company, brief, subject: e.subject, text, jobPost: funded ? null : jobPost,
    model: settings.models.checker, rulesPassed: rules.passed, maxTokens,
  });
  const needsReview = !(rules.passed && checker.passed);
  const checkerOut = { ...checker, attempts: e.checker?.attempts ?? null, rechecked: true };
  const { rows: [out] } = await query(
    `UPDATE emails SET rules=$2, checker=$3, needs_review=$4, updated_at=now() WHERE id=$1 AND status='ready' RETURNING *`,
    [emailId, rules, checkerOut, needsReview],
  );
  await logEvent(e.company_id, 'email_rechecked', { email_id: emailId, needs_review: needsReview, was: e.needs_review });
  return out;
}

export async function writeFollowup(initialEmail) {
  const { llm } = await providers();
  const settings = await getSettings();
  const ctx = await loadContext(initialEmail.company_id);
  const sig = signature(loadProfile());
  const model = settings.models.writer;
  let out;
  let rules;
  for (let attempt = 1; attempt <= 2; attempt++) {
    const res = await llm.run('write_followup', {
      model, system: FOLLOWUP_SYSTEM, schema: FOLLOWUP_SCHEMA, effort: 'low',
      prompt: `Company: ${ctx.company.name}\nContact: ${ctx.contact?.name || 'the team'}\nOriginal subject: ${initialEmail.subject}\nOriginal email:\n${initialEmail.body}${rules ? `\n\nFix: ${rules.issues.map((i) => i.detail).join('; ')}` : ''}`,
      input: { company: ctx.company, contact: ctx.contact, initial: initialEmail },
    });
    await recordUsage({ companyId: initialEmail.company_id, stage: 'followup', model, ...res.usage });
    out = assembleBody(res.json.body, sig);
    rules = checkRules({ subject: `Re: ${initialEmail.subject}`, body: out.body, signature: sig, kind: 'followup' });
    if (rules.passed) break;
  }
  return { subject: `Re: ${initialEmail.subject}`, body: out.body, rules, model };
}
