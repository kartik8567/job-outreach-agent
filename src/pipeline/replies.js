// Replies from companies. Gmail sync stores each reply in full (quoted history and signature removed). Haiku sorts it
// into a kind and drafts Kartik's answer, which he reads, edits and sends with the same Send button, daily limit,
// 4-minute spacing and bounce pause as every other email. Nothing here sends anything.
//
// - Only the newest unanswered message in a conversation gets a draft; older ones are superseded.
// - If Kartik already answered in Gmail, no draft.
// - Automatic replies get no draft. "Stop" puts the company on the do-not-contact list, no draft.
// - A rejection gets a short gracious draft and the company's outcome becomes Rejected.
// - Salary, availability and notice period are never made up: the draft carries "[fill in: ...]" and cannot be sent
//   until he writes them.
import { query } from '../db/pool.js';
import { config, HAIKU } from '../config.js';
import { providers } from '../providers/index.js';
import { setStage, recordUsage, logEvent, suppress } from '../lib/store.js';
import { loadProfile, signature } from '../lib/profile.js';
import { costUsd } from '../lib/pricing.js';
import { checkRules, fillIns } from './rules.js';
import { assembleBody } from './writer.js';
import { checkEmail } from './checker.js';
import { fixDashes, stripMarkdown } from './freefix.js';
import { REPLY_CLASSIFY_SYSTEM, REPLY_CLASSIFY_SCHEMA, REPLY_WRITER_SYSTEM, REPLY_SCHEMA } from './prompts.js';

export const REPLY_KIND_LABELS = {
  interested: 'Interested / call invite', not_now: 'Not now, keep in touch', question: 'Question or a request',
  task: 'Take-home or task', rejection: 'Rejection', auto_reply: 'Automatic reply', stop: 'Asked to stop',
};
export const REPLY_STATE_LABELS = {
  new: 'Waiting for a draft', draft_ready: 'Draft ready', no_reply_needed: 'No reply needed', sent: 'Sent',
  answered_in_gmail: 'Answered in Gmail', superseded: 'They wrote again', error: 'Could not draft',
};

const hasLabel = (m, l) => (m.labels || []).includes(l);
export const addressOf = (from) => (String(from || '').match(/[^<\s"]+@[^>\s"]+/)?.[0] || '').toLowerCase();
export function parseFrom(from) {
  const email = addressOf(from);
  const name = String(from || '').replace(/<[^>]*>/, '').replace(/"/g, '').trim();
  return { email, name: name && !name.includes('@') ? name : null };
}

// Their new text: everything above the quoted history ("On ... wrote:", "-----Original Message-----", "From: ... Sent:"),
// without quoted lines, the "-- " signature or "Sent from my iPhone".
export function replyText(text) {
  let raw = String(text || '').replace(/\r\n?/g, '\n');
  // Zoho and some other clients put "---- On <date> <name> wrote ----" on the same line as the signature.
  const inline = raw.search(/-{2,}\s*On\s[^\n]{5,250}?\swrote\s*:?\s*-{2,}/i);
  if (inline >= 0) raw = raw.slice(0, inline);
  const lines = raw.split('\n');
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim();
    const next = (lines[i + 1] || '').trim();
    if (/^On\s.{5,250}\swrote:$/i.test(t)) break;
    if (/^On\s.{5,200}$/i.test(t) && /wrote:$/i.test(next) && next.length < 120) break;
    if (/^-{2,}\s*(Original Message|Forwarded message)/i.test(t)) break;
    if (/^From:\s.+/i.test(t) && /^(Sent|Date|To):\s/i.test(next)) break;
    if (/^_{8,}$/.test(t)) break;
    if (t === '--') break;
    if (/^(Sent from my|Get Outlook for)\b/i.test(t)) break;
    if (/^>/.test(t)) continue;
    out.push(lines[i].replace(/\s+$/, ''));
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

// ---------------------------------------------------------------- Gmail sync
// Stores every message they sent in our conversations (read-only), then marks which ones still need an answer.
export async function syncReplies(gmail, stats = {}, { me = null } = {}) {
  const self = String(me || (await gmail.status()).email || config.fromEmail || '').toLowerCase();
  const { rows } = await query(
    `SELECT DISTINCT ON (e.gmail_thread_id) e.id, e.company_id, e.kind, e.to_email, e.sent_at, e.gmail_thread_id
     FROM emails e
     WHERE e.gmail_thread_id IS NOT NULL AND e.sent_at IS NOT NULL AND e.sent_at > now() - interval '60 days'
     ORDER BY e.gmail_thread_id, CASE e.kind WHEN 'initial' THEN 0 WHEN 'followup' THEN 1 ELSE 2 END, e.id`);
  stats.replies = stats.replies || 0;
  for (const e of rows) {
    const thread = await gmail.getThread(e.gmail_thread_id).catch(() => null);
    if (thread) await recordThread(e, thread, self, stats);
  }
  return stats;
}

const BOUNCE = /mailer-daemon|postmaster|mail delivery (subsystem|system)/i;

async function recordThread(e, thread, self, stats) {
  const mine = (m) => hasLabel(m, 'SENT') || (self && addressOf(m.from) === self);
  const inbound = thread.filter((m) => !hasLabel(m, 'DRAFT') && !mine(m) && !BOUNCE.test(String(m.from || ''))
    && new Date(m.date) >= new Date(e.sent_at));
  for (const m of inbound) {
    const from = parseFrom(m.from);
    if (!from.email) continue;
    const body = replyText(m.text || m.snippet || '');
    const { rows: [r] } = await query(
      `INSERT INTO replies(company_id, email_id, gmail_message_id, gmail_thread_id, rfc_message_id, references_header,
         from_email, from_name, subject, received_at, body)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
       ON CONFLICT (gmail_message_id) DO UPDATE SET body = EXCLUDED.body, updated_at = now()
         WHERE replies.state = 'new' AND replies.body IS DISTINCT FROM EXCLUDED.body
       RETURNING id, (xmax = 0) AS inserted`,
      [e.company_id, e.id, m.id, e.gmail_thread_id, m.rfcMessageId || null, m.references || null, from.email, from.name,
        m.subject || null, m.date, body || '(no text)']);
    // A reply not yet drafted is re-cleaned when the cleaning improves; only a new message counts as new.
    if (r?.inserted) {
      stats.replies++;
      await logEvent(e.company_id, 'reply_received', { reply_id: Number(r.id), from: from.email });
    }
  }
  const { rows: reps } = await query('SELECT * FROM replies WHERE gmail_thread_id = $1 ORDER BY received_at, id', [e.gmail_thread_id]);
  if (!reps.length) return;
  const newest = reps.at(-1);
  for (const r of reps.slice(0, -1)) {
    if (['new', 'draft_ready', 'error'].includes(r.state)) await closeReply(r, 'superseded', 'They wrote again in the same conversation; the newest message gets the draft');
  }
  // Kartik answered in Gmail himself after their newest message (not through the dashboard): no draft.
  const lastMine = thread.filter((m) => mine(m) && !hasLabel(m, 'DRAFT')).map((m) => new Date(m.date).getTime()).sort((a, b) => b - a)[0];
  if (lastMine && lastMine > new Date(newest.received_at).getTime() && ['new', 'draft_ready', 'error'].includes(newest.state)) {
    const { rows: [d] } = newest.draft_email_id ? await query('SELECT sent_at FROM emails WHERE id = $1', [newest.draft_email_id]) : { rows: [] };
    if (!d?.sent_at) await closeReply(newest, 'answered_in_gmail', 'You already answered this in Gmail');
  }
}

// A reply that no longer needs the draft: drop the unsent draft (a queued one is held by the send check).
async function closeReply(r, state, reason) {
  await query('UPDATE replies SET state = $2, state_reason = $3, updated_at = now() WHERE id = $1', [r.id, state, reason]);
  if (r.draft_email_id) {
    await query(`DELETE FROM emails WHERE id = $1 AND kind = 'reply' AND sent_at IS NULL AND (send_state IS NULL OR send_state = 'failed')`, [r.draft_email_id]);
  }
  await logEvent(r.company_id, 'reply_closed', { reply_id: Number(r.id), state, reason });
}

// Drafts for new replies (newest in each conversation only; the rest were superseded above).
export async function draftNewReplies({ limit = 10 } = {}) {
  const { rows } = await query(`SELECT id FROM replies WHERE state = 'new' ORDER BY received_at LIMIT $1`, [limit]);
  const out = { drafted: 0, noReply: 0, errors: 0 };
  for (const r of rows) {
    try {
      const res = await processReply(r.id);
      if (res.state === 'draft_ready') out.drafted++;
      else if (res.state === 'no_reply_needed') out.noReply++;
    } catch (err) {
      out.errors++;
      await query(`UPDATE replies SET state = 'error', state_reason = $2, updated_at = now() WHERE id = $1`, [r.id, String(err.message).slice(0, 300)]);
      const { rows: [x] } = await query('SELECT company_id FROM replies WHERE id = $1', [r.id]);
      await logEvent(x?.company_id || null, 'reply_error', { reply_id: r.id, error: err.message });
    }
  }
  return out;
}

// ---------------------------------------------------------------- classify + draft
async function replyContext(replyId) {
  const { rows: [r] } = await query('SELECT * FROM replies WHERE id = $1', [replyId]);
  if (!r) throw Object.assign(new Error('Reply not found'), { status: 404 });
  const { rows: [company] } = await query('SELECT * FROM companies WHERE id = $1', [r.company_id]);
  const { rows: [ours] } = r.email_id ? await query('SELECT id, subject, body, to_email FROM emails WHERE id = $1', [r.email_id]) : { rows: [] };
  const { rows: [rb] } = await query('SELECT brief FROM research_briefs WHERE company_id = $1', [r.company_id]);
  const { rows: [jobPost] } = await query('SELECT url, title FROM job_posts WHERE company_id = $1 ORDER BY created_at LIMIT 1', [r.company_id]);
  return { r, company, ours: ours || null, brief: rb?.brief || {}, jobPost: jobPost || null };
}

const usageCost = (model, u = {}) => costUsd({ model, input_tokens: u.input_tokens, output_tokens: u.output_tokens, cache_read_tokens: u.cache_read_input_tokens, cache_write_tokens: u.cache_creation_input_tokens });

export async function classifyReply(ctx) {
  const { llm } = await providers();
  const { r, company } = ctx;
  const out = await llm.run('classify_reply', {
    model: HAIKU, system: REPLY_CLASSIFY_SYSTEM, schema: REPLY_CLASSIFY_SCHEMA, effort: 'low', maxTokens: 1200, thinking: false,
    prompt: `Company: ${company.name}\nFrom: ${r.from_name ? `${r.from_name} <${r.from_email}>` : r.from_email}\nSubject: ${r.subject || ''}\n\nTheir message:\n${r.body}`,
    input: { body: r.body, from: r.from_email, fromName: r.from_name, subject: r.subject },
  });
  await recordUsage({ companyId: r.company_id, stage: 'reply', model: HAIKU, ...out.usage });
  return { json: out.json, usd: usageCost(HAIKU, out.usage) };
}

function greetingName(r, cls) {
  const n = String(cls?.first_name || r.from_name || '').trim().split(/\s+/)[0];
  return n && /^[A-Za-z][A-Za-z'-]{1,30}$/.test(n) && !/^(team|hiring|careers|jobs|hr|info|hello|support|no-?reply)$/i.test(n) ? n : null;
}

export async function writeReplyDraft(ctx, cls) {
  const { llm } = await providers();
  const { r, company, ours, brief, jobPost } = ctx;
  const profile = loadProfile();
  const sig = signature(profile);
  const name = greetingName(r, cls);
  const greeting = name ? `Hi ${name},` : `Hi ${company.name} team,`;
  const facts = [brief.what_they_build, brief.who_for, ...(brief.recent || [])].filter((f) => f?.text).map((f) => `- ${f.text}`).join('\n');
  const out = await llm.run('write_reply', {
    model: HAIKU, system: REPLY_WRITER_SYSTEM, schema: REPLY_SCHEMA, effort: 'low', maxTokens: 1500, thinking: false,
    prompt: [
      `Company: ${company.name}`,
      `Greeting line: ${greeting}`,
      `Kind of reply: ${cls.kind}`,
      `Their questions and requests:\n${(cls.questions || []).map((q) => `- ${q}`).join('\n') || '- none'}`,
      `They asked for: ${Object.entries(cls.asks || {}).filter(([, v]) => v).map(([k]) => k.replace('_', ' ')).join(', ') || 'nothing specific'}`,
      cls.proposed_times?.length ? `Times they offered: ${cls.proposed_times.join('; ')}` : 'Times they offered: none',
      cls.task ? `Their task: ${cls.task}` : null,
      cls.what_they_build_now ? `What they are building now: ${cls.what_they_build_now}` : null,
      jobPost?.title ? `Their job post: ${jobPost.title}` : 'Their job post: none known (do not claim one exists)',
      `\nTheir message:\n${r.body}`,
      ours ? `\nKartik's email they answered (subject "${ours.subject}"):\n${ours.body}` : null,
      `\nResearch brief (facts about them):\n${facts || '- none'}`,
      `\nResume (profile.json):\n${JSON.stringify({ summary: profile.summary, skills: profile.skills, experience: profile.experience, projects: profile.projects, education: profile.education, achievements: profile.achievements })}`,
    ].filter(Boolean).join('\n'),
    input: { body: r.body, kind: cls.kind, greeting, questions: cls.questions || [], asks: cls.asks || {}, times: cls.proposed_times || [], building: cls.what_they_build_now || null, company: company.name },
  });
  await recordUsage({ companyId: r.company_id, stage: 'reply', model: HAIKU, ...out.usage });
  const text = dropInventedAvailability(fixDashes(stripMarkdown(String(out.json?.body || ''))), cls);
  return { ...assembleBody(text, sig), greeting, answered: out.json?.answered || [], usd: usageCost(HAIKU, out.usage) };
}

// His availability, start date and notice period are his to give. A sentence that states them (outside a
// [fill in] note) is dropped in code; accepting a time they offered is kept.
const START_CLAIM = /\b(I can start|I could start|start (?:immediately|right away|from)|my notice period|notice period is|I'm available from|I am available from)\b/i;
const FREE_CLAIM = /\b(I'm|I am) (?:free|available)\b|\bfree most\b|\bmy (?:calendar|schedule) is (?:open|free|flexible)\b/i;
export function dropInventedAvailability(text, cls = {}) {
  const offered = (cls.proposed_times || []).length > 0;
  return String(text).split(/\n{2,}/).map((para) => {
    const sentences = para.match(/[^.!?]+(?:[.!?]+|$)\s*/g) || [para];
    const kept = sentences.filter((x) => FILL_IN_RE_LOCAL.test(x) || !(START_CLAIM.test(x) || (!offered && FREE_CLAIM.test(x))));
    return kept.join('').trim();
  }).filter(Boolean).join('\n\n');
}
const FILL_IN_RE_LOCAL = /\[\s*fill in\b/i;

// Their message counts as a source for what they said (so restating it is not an unsupported claim).
function briefWithReply(brief, r) {
  const recent = [...(brief.recent || []), { text: r.body.slice(0, 2000), source_url: `gmail:${r.gmail_message_id}` }];
  return { ...brief, recent };
}

/**
 * Checks a reply draft: the writing rules (in code), the fact checker (Haiku: facts about Kartik must be on the resume,
 * facts about them must be in their message or the brief), and the "[fill in]" parts. Returns what to store.
 */
export async function checkReplyDraft(ctx, { subject, body, text, replyKind }) {
  const { r, company, brief, jobPost } = ctx;
  const sig = signature(loadProfile());
  const rules = checkRules({ subject, body, signature: sig, kind: 'reply', track: company.track || 'job', replyKind });
  let usd = 0;
  const checker = await checkEmail({
    companyId: r.company_id, company, brief: briefWithReply(brief, r), subject, text, jobPost, model: HAIKU, rulesPassed: rules.passed,
    stage: 'reply', onUsage: (u) => { usd += usageCost(HAIKU, u); },
  });
  const fills = fillIns(body);
  const needsReview = !rules.passed || !checker.passed || fills.length > 0;
  return { rules, checker: { ...checker, fill_in: fills }, needsReview, usd };
}

/**
 * Classifies one reply and, when it needs an answer, writes the draft (one classify + one draft + the fact check,
 * all Haiku, recorded in api_usage). regenerate: write a new draft for the same reply (the classification is kept).
 */
export async function processReply(replyId, { regenerate = false } = {}) {
  const ctx = await replyContext(replyId);
  const { r, company } = ctx;
  if (!regenerate && r.state !== 'new') return { state: r.state, skipped: true };
  if (regenerate && !['draft_ready', 'error', 'new'].includes(r.state)) throw Object.assign(new Error(`This reply is ${REPLY_STATE_LABELS[r.state] || r.state}; there is nothing to redraft`), { status: 409 });
  let usd = 0;
  let cls = r.classification;
  if (!cls || !regenerate) {
    const c = await classifyReply(ctx);
    cls = c.json;
    usd += c.usd;
    await query('UPDATE replies SET kind = $2, classification = $3, updated_at = now() WHERE id = $1', [r.id, cls.kind, cls]);
  }

  if (cls.kind === 'auto_reply' || cls.kind === 'stop') {
    const reason = cls.kind === 'auto_reply'
      ? 'An automatic reply (out of office or a ticket); nothing to answer'
      : 'They asked not to be emailed again; the company is on the do-not-contact list';
    if (cls.kind === 'stop') {
      await suppress(company.domain || r.from_email, `They asked to stop: "${r.body.slice(0, 120)}"`);
      await suppress(r.from_email, `They asked to stop: "${r.body.slice(0, 120)}"`);
      await setStage(r.company_id, 'suppressed', { by: 'reply', reason: 'They asked not to be emailed again' });
    }
    await query(`UPDATE replies SET state = 'no_reply_needed', state_reason = $2, cost_usd = cost_usd + $3, updated_at = now() WHERE id = $1`, [r.id, reason, usd]);
    await logEvent(r.company_id, 'reply_no_draft', { reply_id: Number(r.id), kind: cls.kind, reason, cost_usd: usd });
    return { state: 'no_reply_needed', kind: cls.kind, usd };
  }
  if (cls.kind === 'rejection' && !['rejected', 'interview'].includes(company.stage)) {
    await setStage(r.company_id, 'rejected', { by: 'reply', reason: cls.summary || 'They said no' });
  }

  const draft = await writeReplyDraft(ctx, cls);
  usd += draft.usd;
  const subject = `Re: ${String(r.subject || ctx.ours?.subject || company.name).replace(/^(re|fwd?):\s*/gi, '').trim()}`;
  const checked = await checkReplyDraft(ctx, { subject, body: draft.body, text: draft.text, replyKind: cls.kind });
  usd += checked.usd;
  const emailId = await storeDraft(r, { subject, body: draft.body, rules: checked.rules, checker: checked.checker, needsReview: checked.needsReview });
  await query(`UPDATE replies SET state = 'draft_ready', state_reason = NULL, draft_email_id = $2, cost_usd = cost_usd + $3, updated_at = now() WHERE id = $1`, [r.id, emailId, usd]);
  await logEvent(r.company_id, 'reply_drafted', { reply_id: Number(r.id), email_id: emailId, kind: cls.kind, needs_review: checked.needsReview, fill_in: checked.checker.fill_in.length, cost_usd: usd, regenerate });
  return { state: 'draft_ready', kind: cls.kind, emailId, usd, needsReview: checked.needsReview };
}

// One draft row per reply (kind 'reply'), to the address that wrote, in their thread. Never a Gmail draft.
async function storeDraft(r, { subject, body, rules, checker, needsReview, model = HAIKU }) {
  const { rows: [e] } = await query(
    `INSERT INTO emails(company_id, kind, parent_id, reply_id, to_email, subject, body, model, rules, checker, needs_review, status, gmail_thread_id)
     VALUES ($1, 'reply', $2, $3, $4, $5, $6, $7, $8, $9, $10, 'ready', $11)
     ON CONFLICT (reply_id) WHERE reply_id IS NOT NULL DO UPDATE SET subject = EXCLUDED.subject, body = EXCLUDED.body, model = EXCLUDED.model,
       rules = EXCLUDED.rules, checker = EXCLUDED.checker, needs_review = EXCLUDED.needs_review, reviewed_at = NULL, version = emails.version + 1, updated_at = now()
     WHERE emails.sent_at IS NULL AND emails.send_state IS DISTINCT FROM 'sending' AND emails.send_state IS DISTINCT FROM 'queued'
     RETURNING id`,
    [r.company_id, r.email_id, r.id, r.from_email, subject, body, model, rules, checker, needsReview, r.gmail_thread_id]);
  if (!e) throw Object.assign(new Error('The answer to this reply is already sent or queued'), { status: 409 });
  return Number(e.id);
}

/**
 * Saves a draft Kartik wrote himself (or approved) as the answer to a reply, checked like any other reply draft.
 * Used for the Starloom answer he approved. One fact-check call (Haiku).
 */
export async function saveOwnReplyDraft(replyId, bodyText) {
  const ctx = await replyContext(replyId);
  const { r, company } = ctx;
  const sig = signature(loadProfile());
  const { text, body } = assembleBody(String(bodyText).replace(new RegExp(`\\n?${sig.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`), '').trim(), sig);
  const subject = `Re: ${String(r.subject || ctx.ours?.subject || company.name).replace(/^(re|fwd?):\s*/gi, '').trim()}`;
  const checked = await checkReplyDraft(ctx, { subject, body, text, replyKind: r.kind });
  const emailId = await storeDraft(r, { subject, body, rules: checked.rules, checker: { ...checked.checker, edited_by_user: true }, needsReview: checked.needsReview, model: 'kartik' });
  await query(`UPDATE replies SET state = 'draft_ready', state_reason = NULL, draft_email_id = $2, cost_usd = cost_usd + $3, updated_at = now() WHERE id = $1`, [r.id, emailId, checked.usd]);
  await logEvent(r.company_id, 'reply_drafted', { reply_id: Number(r.id), email_id: emailId, kind: r.kind, needs_review: checked.needsReview, fill_in: checked.checker.fill_in.length, cost_usd: checked.usd, by: 'kartik' });
  return { emailId, ...checked };
}

// Rough cost of one more draft (draft + fact check on Haiku), for the Regenerate button.
export function redraftEstimateUsd() {
  return costUsd({ model: HAIKU, input_tokens: 7000, output_tokens: 600 }) + costUsd({ model: HAIKU, input_tokens: 6000, output_tokens: 700 });
}

// Replies for one company (company page, review screen).
export async function repliesFor(companyId) {
  const { rows } = await query(
    `SELECT r.id, r.email_id, r.from_email, r.from_name, r.subject, r.received_at, r.body, r.kind, r.state, r.state_reason,
            r.draft_email_id, r.cost_usd::float AS cost_usd, r.classification->'questions' AS questions, r.classification->>'summary' AS summary
     FROM replies r WHERE r.company_id = $1 ORDER BY r.received_at DESC, r.id DESC`, [companyId]);
  return rows.map((x) => ({ ...x, kind_label: REPLY_KIND_LABELS[x.kind] || null, state_label: REPLY_STATE_LABELS[x.state] || x.state }));
}
