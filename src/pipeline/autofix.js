// Unsent emails written before the current rules: find the ones that fail them now, rewrite them once in the
// current style (one writer + checker attempt, with a spend check), and skip the ones whose company no longer
// passes the ICP. Sent emails are never touched. An email that already has a Gmail draft is rewritten in the app;
// the old Gmail draft is left as it is and shown as out of date (the app never edits or deletes Gmail drafts).
import { query } from '../db/pool.js';
import { config } from '../config.js';
import { getSettings, logEvent } from '../lib/store.js';
import { loadProfile, signature } from '../lib/profile.js';
import { costUsd, USD_TO_INR } from '../lib/pricing.js';
import { checkRules } from './rules.js';
import { writeEmail } from './writer.js';
import { skipByIcp, failReason } from './icp.js';

// Writer + checker output tokens are capped per call, so the worst case of one attempt is known in advance.
// (The writer can think before answering, so 4,000 was too tight for some briefs.)
export const FIX_MAX_TOKENS = 8000;
const WORST_INPUT = 8000;
const FALLBACK_USD = 0.004;

const UNSENT = `e.kind = 'initial' AND e.status IN ('ready', 'drafted') AND (e.send_state IS NULL OR e.send_state = 'failed')`;

// The approved example emails are never rewritten or skipped automatically.
export function isApproved(e) {
  return config.styleExampleEmailIds.includes(Number(e.id));
}
// Emails Kartik edited himself are his text too: never rewritten automatically (a skip can be undone, so the ICP
// skip still applies to them).
export function isProtected(e) {
  return isApproved(e) || !!e.checker?.edited_by_user;
}

// The email checked against the rules as they are today (no model call).
export function rulesNow(e, track = 'job') {
  return checkRules({ subject: e.subject, body: e.body, signature: signature(loadProfile()), kind: e.kind, track });
}

// What one automatic fix usually costs: the average writer + checker spend per written email in the last 30 days.
export async function fixEstimate() {
  const { rows: [r] } = await query(
    `SELECT COALESCE(SUM(CASE WHEN stage='writer' THEN 1 ELSE 0 END), 0)::int AS writes,
            json_agg(json_build_object('model', model, 'input_tokens', input_tokens, 'output_tokens', output_tokens)) AS rows
     FROM api_usage WHERE stage IN ('writer', 'checker') AND created_at > now() - interval '30 days'`);
  const total = (r.rows || []).reduce((s, x) => s + costUsd(x), 0);
  const usd = r.writes >= 3 ? total / r.writes : FALLBACK_USD;
  return { usd: Number(usd.toFixed(4)), inr: Number((usd * USD_TO_INR).toFixed(2)) };
}

// Unsent first emails that fail the current rules, oldest first.
export async function fixCandidates() {
  const { rows } = await query(
    `SELECT e.*, c.name AS company, c.track, c.stage, c.icp, c.icp_override FROM emails e JOIN companies c ON c.id = e.company_id
     WHERE ${UNSENT} AND c.stage NOT IN ('skipped', 'suppressed') ORDER BY e.id`);
  return rows.map((e) => ({ e, rules: rulesNow(e, e.track || 'job') }))
    .filter((x) => !x.rules.passed && !isProtected(x.e))
    .map(({ e, rules }) => ({ id: e.id, company_id: e.company_id, company: e.company, status: e.status, has_gmail_draft: !!e.gmail_draft_id, issues: rules.issues.map((i) => i.detail) }));
}

// Companies with an unsent email that now fail the ICP: skipped with the reason (approved examples only listed).
export async function skipFailingIcp({ apply = true } = {}) {
  const { rows } = await query(
    `SELECT e.id, e.checker, e.company_id, c.name, c.icp FROM emails e JOIN companies c ON c.id = e.company_id
     WHERE ${UNSENT} AND c.stage NOT IN ('skipped', 'suppressed') AND NOT c.icp_override AND c.icp IS NOT NULL AND (c.icp->>'pass')::boolean = false
     ORDER BY e.id`);
  const skipped = [];
  const kept = [];
  for (const r of rows) {
    const reason = failReason(r.icp);
    if (isApproved(r)) { kept.push({ email_id: r.id, company: r.name, reason, why: 'an approved example email' }); continue; }
    if (apply) {
      await skipByIcp(r.company_id, reason);
      await logEvent(r.company_id, 'email_skipped_icp', { email_id: r.id, reason });
    }
    skipped.push({ email_id: r.id, company: r.name, reason });
  }
  return { skipped, kept };
}

// The worst case of one fix (writer + checker at the output cap).
export async function worstFixUsd() {
  const s = await getSettings();
  return costUsd({ model: s.models.writer, input_tokens: WORST_INPUT, output_tokens: FIX_MAX_TOKENS })
    + costUsd({ model: s.models.checker, input_tokens: WORST_INPUT, output_tokens: FIX_MAX_TOKENS });
}

// Within today's budget (Settings: daily budget), counting the worst case of the next call.
export async function withinDailyBudget(worst) {
  const s = await getSettings();
  const { rows } = await query(
    `SELECT model, input_tokens, output_tokens, cache_read_tokens, web_searches FROM api_usage
     WHERE (created_at AT TIME ZONE $1)::date = (now() AT TIME ZONE $1)::date`, [config.tz]);
  const today = rows.reduce((sum, r) => sum + costUsd(r), 0);
  return today + worst <= s.dailyBudgetUsd;
}

// Rewrites one unsent email in the current style. maxAttempts 1 = one writer + checker call and no second
// rewrite (the bulk pass); the button allows a second attempt when the first still fails a check.
export async function autoFixEmail(emailId, { canSpend = null, maxAttempts = 1 } = {}) {
  const { rows: [e] } = await query('SELECT e.*, c.track FROM emails e JOIN companies c ON c.id=e.company_id WHERE e.id=$1', [emailId]);
  if (!e) throw Object.assign(new Error('Email not found'), { status: 404 });
  if (e.kind !== 'initial') throw Object.assign(new Error('Only a first email can be fixed automatically'), { status: 400 });
  if (!['ready', 'drafted'].includes(e.status) || ['queued', 'sending', 'sent'].includes(e.send_state)) {
    throw Object.assign(new Error('Only an unsent email can be rewritten'), { status: 409 });
  }
  const worst = await worstFixUsd();
  const guard = canSpend || (async () => withinDailyBudget(worst));
  if (!(await guard(1))) throw Object.assign(new Error("Today's API budget would be exceeded; raise it in Settings or try tomorrow"), { status: 429, code: 'budget' });
  const before = { subject: e.subject, issues: rulesNow(e, e.track || 'job').issues.map((i) => i.detail) };
  // Past maxAttempts (or the spend check) the writer stops and keeps the last result, flagged for review.
  let attempts = 0;
  const limited = async (n) => { if (n > maxAttempts || !(await guard(n))) return false; attempts = n; return true; };
  const out = await writeEmail(e.company_id, { force: true, replaceDraft: true, maxTokens: FIX_MAX_TOKENS, canSpend: limited });
  await logEvent(e.company_id, 'email_autofix', { email_id: emailId, before: before.issues, needs_review: out.needs_review, stale_gmail_draft: !!out.stale_gmail_draft, attempts });
  return out;
}
