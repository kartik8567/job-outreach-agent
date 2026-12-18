// Stage 4: write the email. Facts about the company come from the sourced brief; facts about Kartik
// come only from profile.json. Every draft goes through the rules check and the fact checker; on failure
// it is regenerated once with the problems listed, and if it still fails it is flagged for review.
import { query } from '../db/pool.js';
import { providers } from '../providers/index.js';
import { getSettings, setStage, recordUsage, isSuppressed, logEvent } from '../lib/store.js';
import { loadProfile, profileItems, signature } from '../lib/profile.js';
import { checkRules } from './rules.js';
import { checkEmail, briefFacts } from './checker.js';
import { WRITER_SYSTEM, EMAIL_SCHEMA, FOLLOWUP_SYSTEM, FOLLOWUP_SCHEMA } from './prompts.js';

const SIGN_OFF = /^(thanks|thank you|best|regards|best regards|cheers|warm regards|kind regards),?\s*$/i;

// Keeps the model's text up to its sign-off line, drops anything after it (a name it should not have
// written), and appends the real signature.
export function assembleBody(modelBody, sig) {
  const lines = String(modelBody || '').replace(/\r\n/g, '\n').trim().split('\n');
  let end = -1;
  for (let i = lines.length - 1; i >= 0; i--) if (SIGN_OFF.test(lines[i].trim())) { end = i; break; }
  const kept = end >= 0 ? lines.slice(0, end + 1) : [...lines, '', 'Thanks,'];
  const text = kept.join('\n').replace(/[ \t]+$/gm, '').trim();
  return { text, body: `${text}\n${sig}` };
}

function pickItems(brief, items, profile) {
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
  return chosen.slice(0, 3).map((it) => {
    const exp = /^exp(\d+)/.exec(it.id);
    return { ...it, employer: exp ? profile.experience[Number(exp[1])].company : null };
  });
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

export async function writeEmail(companyId, { force = false } = {}) {
  const { llm } = await providers();
  const settings = await getSettings();
  const ctx = await loadContext(companyId);
  const { company, brief, contact, jobPost } = ctx;
  if (!contact) throw new Error('No public contact for this company; apply via the careers page');
  if (await isSuppressed(company.domain)) throw new Error(`${company.domain} is on the suppression list`);
  const { rows: [existing] } = await query(`SELECT * FROM emails WHERE company_id=$1 AND kind='initial'`, [companyId]);
  if (existing && existing.status !== 'ready') throw new Error('This email is already a Gmail draft. Edit it in Gmail, or delete the draft and reset the company.');
  if (existing && !force) return existing;

  const profile = loadProfile();
  const items = pickItems(brief, profileItems(profile), profile);
  const funded = company.track === 'funded';
  const role = funded ? 'backend / full-stack engineer' : (jobPost?.title || settings.targetRoles[0]);
  const sig = signature(profile);
  const model = settings.models.writer;
  const facts = briefFacts(brief).map((f) => `- ${f.text}${f.date ? ` (${f.date})` : ''} [source: ${f.source_url}]`).join('\n');
  const basePrompt = [
    `Company: ${company.name} (${company.website})`,
    `Contact: ${contact.email}${contact.name ? `, name: ${contact.name}` : ' (no name; greet the team)'}${contact.role ? `, ${contact.role}` : ''}`,
    funded
      ? `Track: funded. They recently raised money${company.funding?.round ? ` (${company.funding.round}${company.funding.amount ? `, ${company.funding.amount}` : ''}, ${company.funding.date})` : ''}. There is no job post: ask to join the engineering team as a ${role}.`
      : `Role: ${role}${jobPost ? ` (job post: "${jobPost.title}", ${jobPost.url})` : ' (no specific job post)'}`,
    '', 'Research brief (use only these company facts, cite the source URL for each one you use):', facts,
    '', 'Suggested hooks:', ...(brief.hooks || []).map((h) => `- ${h.hook}`),
    '', 'Resume items you may use (only these facts about the candidate; pick the 1 or 2 most relevant):',
    ...items.map((i) => `- [${i.id}] ${i.where}: ${i.text}`),
    '', `Candidate skills (resume): ${Object.values(profile.skills).flat().join(', ')}`,
    `Candidate name for the subject: ${profile.name}`,
  ].join('\n');

  let attempt = 0;
  let feedback = '';
  let result;
  while (attempt < 2) {
    attempt++;
    const out = await llm.run('write_email', {
      model, system: WRITER_SYSTEM, schema: EMAIL_SCHEMA, effort: 'medium',
      prompt: feedback ? `${basePrompt}\n\nYour previous draft failed these checks. Fix every one:\n${feedback}` : basePrompt,
      input: { company, brief, items, jobPost: funded ? null : jobPost, contact, role, attempt, feedback, track: company.track || 'job' },
    });
    await recordUsage({ companyId, stage: 'writer', model, ...out.usage });
    const subject = String(out.json.subject || '').trim();
    const { text, body } = assembleBody(out.json.body, sig);
    const rules = checkRules({ subject, body, signature: sig, track: company.track || 'job' });
    const checker = await checkEmail({
      companyId, company, brief, subject, text, writerClaims: out.json.company_claims || [], jobPost: funded ? null : jobPost, model: settings.models.checker, rulesPassed: rules.passed,
    });
    result = { subject, body, rules, checker, model: out.model || model };
    if (rules.passed && checker.passed) break;
    feedback = [...rules.issues, ...checker.issues].map((i) => `- ${i.detail}`).join('\n');
    await logEvent(companyId, 'email_regenerate', { attempt, issues: rules.issues.length + checker.issues.length });
  }

  const needsReview = !(result.rules.passed && result.checker.passed);
  const checkerOut = { ...result.checker, attempts: attempt };
  const { rows: [email] } = await query(
    `INSERT INTO emails(company_id, kind, to_email, subject, body, model, rules, checker, needs_review)
     VALUES ($1,'initial',$2,$3,$4,$5,$6,$7,$8)
     ON CONFLICT (company_id, kind) DO UPDATE SET to_email=EXCLUDED.to_email, subject=EXCLUDED.subject, body=EXCLUDED.body,
       model=EXCLUDED.model, rules=EXCLUDED.rules, checker=EXCLUDED.checker, needs_review=EXCLUDED.needs_review,
       version=emails.version+1, updated_at=now()
     RETURNING *`,
    [companyId, contact.email, result.subject, result.body, result.model, result.rules, checkerOut, needsReview],
  );
  await setStage(companyId, 'email_ready', { needs_review: needsReview, attempts: attempt });
  return email;
}

// Kartik edited the email on the company page: re-run the code rules (no LLM cost) and store.
export async function saveEditedEmail(emailId, { subject, body }) {
  const { rows: [e] } = await query('SELECT * FROM emails WHERE id=$1', [emailId]);
  if (!e) throw new Error('Email not found');
  if (e.status !== 'ready') throw new Error('Already a Gmail draft; edit it in Gmail');
  const sig = signature(loadProfile());
  const { rows: [co] } = await query('SELECT track FROM companies WHERE id=$1', [e.company_id]);
  const rules = checkRules({ subject, body, signature: sig, kind: e.kind, track: co?.track || 'job' });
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
  const { company, brief, jobPost } = await loadContext(e.company_id);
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
