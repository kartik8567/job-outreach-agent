// CLI:  npm run pipeline -- --limit 3 [--no-discover]
//       npm run discover
//       npm run sync-gmail
import { pool } from './db/pool.js';
import { migrate } from './db/migrate.js';
import { config } from './config.js';
import { runPipeline } from './pipeline/run.js';
import { discover } from './pipeline/discover.js';
import { syncGmail, prepareFollowups } from './pipeline/tracker.js';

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
  } else {
    throw new Error('Usage: node src/cli.js pipeline [--limit N] [--no-discover] | discover | sync-gmail');
  }
  console.log(JSON.stringify(out, null, 2));
}

main()
  .catch((e) => { console.error(e.message); process.exitCode = 1; })
  .finally(() => pool.end());
