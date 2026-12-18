// Checks the current data for a company that could be emailed twice. Free: no API calls, nothing sent.
//  - conflicts: two sent first emails that match each other (same name, domain or recipient address/domain);
//  - twins: companies not yet emailed that match one already emailed. With --apply they are skipped with the reason
//    (the normal skip stage, so they leave every to-do list; Undo skip on the company page brings one back).
//   npm run duplicates -- [--apply]
import { pool } from '../src/db/pool.js';
import { duplicateReport } from '../src/pipeline/contacted.js';

async function main() {
  const apply = process.argv.includes('--apply');
  const out = await duplicateReport({ apply });
  console.log(JSON.stringify({ applied: apply, ...out }, null, 2));
}

main().catch((e) => { console.error(e.message); process.exitCode = 1; }).finally(() => pool.end());
