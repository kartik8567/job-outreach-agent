// Brings unsent emails up to the current rules, once:
//  1. companies with an unsent email that now fail the ICP are skipped with the reason;
//  2. every unsent email that fails a rule or was flagged gets the FREE fix (code only, no model call);
//  3. only with --paid: an email still left with a fact problem is rewritten once (one writer + checker call), while
//     the worst case of the next one still fits under --max-usd. Without --paid nothing is spent.
// Sent emails, approved examples and emails Kartik edited are never touched. Nothing is sent and no Gmail draft is
// created, edited or deleted (an old Gmail draft is only marked as out of date in the app).
//   npm run fix-emails -- [--ids 4,9] [--dry-run] [--paid --max-usd 0.04]   (--ids: only these emails)
import { pool, query } from '../src/db/pool.js';
import { costUsd } from '../src/lib/pricing.js';
import { skipFailingIcp, fixCandidates, autoFixEmail, worstFixUsd, freeFixEmail } from '../src/pipeline/autofix.js';

const args = process.argv.slice(2);
const arg = (name) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : null; };

async function main() {
  const maxUsd = Number(arg('max-usd') || 0.04);
  if (!(maxUsd >= 0 && maxUsd <= 0.5)) throw new Error('--max-usd must be between 0 and 0.5');
  const dry = args.includes('--dry-run');
  const { rows: [start] } = await query('SELECT COALESCE(max(id), 0)::bigint AS id FROM api_usage');
  const spent = async () => (await query('SELECT * FROM api_usage WHERE id > $1', [start.id])).rows.reduce((s, r) => s + costUsd(r), 0);
  const worst = await worstFixUsd();
  const canSpend = async () => (await spent()) + worst <= maxUsd;

  const icp = await skipFailingIcp({ apply: !dry && !args.includes('--ids') });
  const only = String(arg('ids') || '').split(',').map(Number).filter((x) => Number.isInteger(x) && x > 0);
  const candidates = (await fixCandidates()).filter((c) => !only.length || only.includes(c.id));
  const paid = args.includes('--paid');
  const free = [];
  for (const c of candidates) {
    if (dry) { free.push({ id: c.id, company: c.company, dry_run: true }); continue; }
    try {
      const out = await freeFixEmail(c.id, { allowProtected: false });
      free.push({ id: c.id, company: c.company, changed: out.changed, changes: out.changes, resolved: out.resolved,
        clean: !out.email.needs_review, still_facts: out.remaining.facts, still_rules: out.remaining.rules, unchecked: out.remaining.unchecked,
        stale_gmail_draft: !!out.email.stale_gmail_draft, subject: out.email.subject, body: out.email.body });
    } catch (err) { free.push({ id: c.id, company: c.company, error: err.message }); }
  }
  const fixed = [];
  const notFixed = [];
  for (const c of paid ? free.filter((x) => x.still_facts?.length) : []) {
    if (!(await canSpend())) { notFixed.push({ ...c, why: 'spend cap' }); continue; }
    try {
      const e = await autoFixEmail(c.id, { canSpend, maxAttempts: 1 });
      fixed.push({ id: c.id, company: c.company, before: c.issues, subject: e.subject, needs_review: e.needs_review,
        rules_now: (e.rules?.issues || []).map((i) => i.detail), checker: (e.checker?.issues || []).map((i) => i.detail),
        stale_gmail_draft: !!e.stale_gmail_draft, angle: e.angle, body: e.body });
    } catch (err) {
      notFixed.push({ ...c, why: err.message });
    }
  }
  console.log(JSON.stringify({ icp_skipped: icp.skipped, icp_kept: icp.kept, free_fixed: free, paid_rewrites: fixed, not_fixed: notFixed, worst_per_fix_usd: Number(worst.toFixed(5)), spend_usd: Number((await spent()).toFixed(5)), max_usd: maxUsd }, null, 2));
}

main().catch((e) => { console.error(e.message); process.exitCode = 1; }).finally(() => pool.end());
