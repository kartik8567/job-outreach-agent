// Scores every company against the ICP rules and finds websites for the ones still waiting for one.
// Free code checks and free page fetches (robots.txt respected); a small Haiku call only for an ambiguous site,
// and one web search per company only when Settings allows it. Every model call is recorded in api_usage and
// checked against --max-usd before it is made.
//   npm run icp -- [--max-usd 0.05] [--no-model]
// Companies with no email yet that fail are skipped with the reason (un-skip on the company page). Companies at
// email stage or later are never researched again or rewritten: they are only scored and listed when they fail.
import { pool, query } from '../src/db/pool.js';
import { getSettings } from '../src/lib/store.js';
import { costUsd } from '../src/lib/pricing.js';
import { screenCompany, spendGuard } from '../src/pipeline/icp.js';
import { autoResolveWebsites } from '../src/pipeline/website.js';

const args = process.argv.slice(2);
const arg = (name) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : null; };

async function main() {
  const maxUsd = Number(arg('max-usd') || 0.05);
  if (!(maxUsd >= 0 && maxUsd <= 0.5)) throw new Error('--max-usd must be between 0 and 0.5');
  const useModel = !args.includes('--no-model');
  const { rows: [start] } = await query('SELECT COALESCE(MAX(id), 0) AS id FROM api_usage');
  const canSpend = spendGuard(start.id, maxUsd);
  const settings = await getSettings();

  const websites = await autoResolveWebsites({ canSpend, limit: 200 });

  const { rows } = await query(`SELECT id, name, stage FROM companies WHERE domain IS NOT NULL AND stage <> 'suppressed' ORDER BY id`);
  const results = [];
  for (const c of rows) {
    try {
      const r = await screenCompany(c.id, { apply: true, useModel: useModel && c.stage !== 'skipped', canSpend, settings });
      results.push({ id: c.id, name: c.name, stage: c.stage, score: r.total, pass: r.pass, skip: r.skip?.category || null, reason: r.pass ? null : (r.skip?.reason || `below ${r.threshold}`), action: r.action, model: r.model?.kind || null });
    } catch (err) {
      results.push({ id: c.id, name: c.name, stage: c.stage, error: err.message });
    }
  }
  const scored = results.filter((r) => !r.error);
  const reasons = {};
  for (const r of scored.filter((x) => !x.pass)) reasons[r.skip || 'below_threshold'] = (reasons[r.skip || 'below_threshold'] || 0) + 1;
  const { rows: used } = await query('SELECT * FROM api_usage WHERE id > $1', [start.id]);
  const out = {
    threshold: settings.icpThreshold,
    websiteSearch: settings.websiteSearchOn,
    websites,
    pass: scored.filter((r) => r.pass).length,
    fail: scored.filter((r) => !r.pass).length,
    failReasons: Object.entries(reasons).sort((a, b) => b[1] - a[1]),
    skippedNow: scored.filter((r) => r.action === 'skipped'),
    restored: scored.filter((r) => r.action === 'restored').map((r) => ({ id: r.id, name: r.name, score: r.score, was: r.stage })),
    websiteReset: scored.filter((r) => r.action === 'website_reset').map((r) => ({ id: r.id, name: r.name, reason: r.reason })),
    flaggedAtEmailStage: scored.filter((r) => r.action === 'flagged'),
    results,
    calls: used.map((u) => ({ stage: u.stage, company_id: u.company_id, input: u.input_tokens, output: u.output_tokens, searches: u.web_searches })),
    spend_usd: Number(used.reduce((s, r) => s + costUsd(r), 0).toFixed(5)),
    max_usd: maxUsd,
  };
  console.log(JSON.stringify(out, null, 2));
}

main().catch((err) => { console.error(err.message); process.exitCode = 1; }).finally(() => pool.end());
