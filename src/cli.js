// CLI:  npm run pipeline -- --limit 3 [--no-discover]
//       npm run discover
//       npm run sync-gmail
//       npm run repair-domains                 (fix companies stored with a job-board domain; no API calls)
//       npm run retry-contact -- --company 25  (look for a contact again from the stored brief; no new research)
import { pool } from './db/pool.js';
import { migrate } from './db/migrate.js';
import { config } from './config.js';
import { runPipeline } from './pipeline/run.js';
import { discover } from './pipeline/discover.js';
import { syncGmail, prepareFollowups } from './pipeline/tracker.js';
import { repairDomains } from './pipeline/domains.js';
import { processCompany } from './pipeline/run.js';
import { query } from './db/pool.js';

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
  } else if (cmd === 'retry-contact') {
    const id = Number(arg('company'));
    if (!Number.isInteger(id)) throw new Error('--company <id> is required');
    const { rowCount } = await query("UPDATE companies SET stage='researched', attempts=0, last_error=NULL WHERE id=$1 AND stage='no_contact' AND EXISTS (SELECT 1 FROM research_briefs b WHERE b.company_id=$1)", [id]);
    if (!rowCount) throw new Error(`Company ${id} is not at no_contact with a stored brief`);
    out = rest.includes('--no-write') ? { stage: 'researched' } : { stage: await processCompany(id) };
  } else {
    throw new Error('Usage: node src/cli.js pipeline [--limit N] [--no-discover] | discover | sync-gmail | repair-domains | retry-contact --company N [--no-write]');
  }
  console.log(JSON.stringify(out, null, 2));
}

main()
  .catch((e) => { console.error(e.message); process.exitCode = 1; })
  .finally(() => pool.end());
