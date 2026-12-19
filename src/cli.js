// CLI:  npm run pipeline -- --limit 3 [--no-discover]
//       npm run discover
//       npm run sync-gmail
//       npm run repair-domains                 (fix companies stored with a job-board domain; no API calls)
//       npm run retry-contact -- --company 25  (look for a contact again from the stored brief; no new research)
//       npm run clean-funded [-- --dry-run]    (re-read funded companies' headlines with the current name rules; no API calls)
//       npm run recheck [-- --emails 4,7]      (re-run only the fact checker on unsent emails; default: those needing review)
import { pool } from './db/pool.js';
import { migrate } from './db/migrate.js';
import { config } from './config.js';
import { runPipeline } from './pipeline/run.js';
import { discover, cleanFundedNames, cleanJunkNames } from './pipeline/discover.js';
import { syncGmail, prepareFollowups } from './pipeline/tracker.js';
import { repairDomains } from './pipeline/domains.js';
import { processCompany } from './pipeline/run.js';
import { query } from './db/pool.js';
import { recheckEmail } from './pipeline/writer.js';
import { withLock, getSettings } from './lib/store.js';
import { costUsd } from './lib/pricing.js';

// The recheck stops before a call that could take its spend past --max-usd (default $0.05). Each checker call is
// capped at RECHECK_MAX_TOKENS output tokens, so its worst case is known before it is made.
const RECHECK_MAX_TOKENS = 6000;

async function recheck(ids, maxUsd) {
  const { rows: [start] } = await query('SELECT COALESCE(max(id), 0)::bigint AS id FROM api_usage');
  const spent = async () => {
    const { rows } = await query('SELECT * FROM api_usage WHERE id > $1', [start.id]);
    return rows.reduce((sum, r) => sum + costUsd(r), 0);
  };
  const worstCall = costUsd({ model: (await getSettings()).models.checker, input_tokens: 12000, output_tokens: RECHECK_MAX_TOKENS });
  const results = [];
  for (const id of ids) {
    const before = await spent();
    if (before + worstCall > maxUsd) { results.push({ email_id: id, skipped: `spend cap: ${before.toFixed(4)} of ${maxUsd} USD already used` }); continue; }
    try {
      const e = await recheckEmail(id, { maxTokens: RECHECK_MAX_TOKENS });
      const ch = e.checker;
      results.push({
        email_id: id, company_id: e.company_id, needs_review: e.needs_review, llm_skipped: !!ch.llm_skipped,
        unsupported_facts: (ch.claims || []).filter((c) => !c.verified).map((c) => `[${c.about}] ${c.claim} -- ${c.why}`),
        other_issues: (ch.issues || []).filter((i) => !/unsupported_(company|candidate)_claim/.test(i.rule)).map((i) => i.detail),
        rules_issues: (e.rules.issues || []).map((i) => i.detail),
        opinions_not_judged: (ch.opinions || []).map((c) => c.claim),
      });
    } catch (err) {
      results.push({ email_id: id, error: err.message });
    }
  }
  return { results, spend_usd: Number((await spent()).toFixed(5)) };
}

process.env.SERVICE_NAME ||= 'cli';
const [cmd, ...rest] = process.argv.slice(2);
const arg = (name) => {
  const i = rest.indexOf(`--${name}`);
  return i >= 0 ? rest[i + 1] : undefined;
};

async function main() {
  await migrate();
  console.error(`[outreach] mode: ${config.mockMode ? 'MOCK (no real API calls)' : 'LIVE'}`);
  let out;
  if (cmd === 'pipeline') {
    const limit = arg('limit') ? Number(arg('limit')) : undefined;
    if (limit !== undefined && (!Number.isInteger(limit) || limit < 0 || limit > 50)) throw new Error('--limit must be 0-50');
    out = await runPipeline({ limit, withDiscover: !rest.includes('--no-discover') });
  } else if (cmd === 'discover') {
    out = await discover();
  } else if (cmd === 'sync-gmail') {
    out = { sync: await syncGmail(), followups: await prepareFollowups() };
  } else if (cmd === 'repair-domains') {
    out = await repairDomains();
  } else if (cmd === 'clean-funded') {
    out = await withLock('discover', async () => ({ ...(await cleanFundedNames({ dryRun: rest.includes('--dry-run') })), junk: await cleanJunkNames({ dryRun: rest.includes('--dry-run') }) }), { ttlSeconds: 600, onBusy: () => ({ skipped: 'a discovery run is in progress; try again later' }) });
  } else if (cmd === 'recheck') {
    const ids = arg('emails')
      ? arg('emails').split(',').map(Number)
      : (await query("SELECT id FROM emails WHERE kind='initial' AND status='ready' AND needs_review ORDER BY id")).rows.map((r) => Number(r.id));
    if (!ids.length || ids.some((x) => !Number.isInteger(x))) throw new Error('--emails must be a comma-separated list of email ids');
    const maxUsd = arg('max-usd') ? Number(arg('max-usd')) : 0.05;
    if (!(maxUsd > 0 && maxUsd <= 1)) throw new Error('--max-usd must be between 0 and 1');
    out = await recheck(ids, maxUsd);
  } else if (cmd === 'retry-contact') {
    const id = Number(arg('company'));
    if (!Number.isInteger(id)) throw new Error('--company <id> is required');
    const { rowCount } = await query("UPDATE companies SET stage='researched', attempts=0, last_error=NULL WHERE id=$1 AND stage='no_contact' AND EXISTS (SELECT 1 FROM research_briefs b WHERE b.company_id=$1)", [id]);
    if (!rowCount) throw new Error(`Company ${id} is not at no_contact with a stored brief`);
    out = rest.includes('--no-write') ? { stage: 'researched' } : { stage: await processCompany(id) };
  } else {
    throw new Error('Usage: node src/cli.js pipeline [--limit N] [--no-discover] | discover | sync-gmail | repair-domains | retry-contact --company N [--no-write] | clean-funded [--dry-run] | recheck [--emails 1,2] [--max-usd 0.05]');
  }
  console.log(JSON.stringify(out, null, 2));
}

main()
  .catch((e) => { console.error(e.message); process.exitCode = 1; })
  .finally(() => pool.end());
