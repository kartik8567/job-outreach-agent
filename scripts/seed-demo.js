// Fills the database with a MOCK_MODE demo by running the real pipeline code against the offline
// fixtures and the mock LLM / mock Gmail. Only runs in mock mode. Usage: node scripts/seed-demo.js [--if-empty]
import { config } from '../src/config.js';
import { pool, query } from '../src/db/pool.js';
import { migrate } from '../src/db/migrate.js';
import { providers } from '../src/providers/index.js';
import { discover } from '../src/pipeline/discover.js';
import { processCompany } from '../src/pipeline/run.js';
import { researchCompany } from '../src/pipeline/research.js';
import { autoDraftReady } from '../src/pipeline/drafts.js';
import { syncGmail, prepareFollowups } from '../src/pipeline/tracker.js';
import { zonedNow } from '../src/worker/index.js';

process.env.SERVICE_NAME ||= 'seed';

async function main() {
  await migrate();
  if (!config.mockMode) { console.log('Not in MOCK_MODE: skipping demo seed.'); return; }
  const { rows: [{ n }] } = await query('SELECT count(*)::int AS n FROM companies');
  if (process.argv.includes('--if-empty') && n > 0) { console.log(`Database already has ${n} companies: skipping demo seed.`); return; }

  const stats = await discover();
  const id = async (domain) => (await query('SELECT id FROM companies WHERE domain=$1', [domain])).rows[0]?.id;
  const [ledgerly, tiffin, kirana, shiplane, medwise, byteforge] = await Promise.all(
    ['ledgerly.example', 'tiffinbox.example', 'kiranacloud.example', 'shiplane.example', 'medwise.example', 'byteforge.example'].map(id),
  );

  // Research -> contact -> email for four companies, then drafts for the ones that passed every check.
  for (const c of [ledgerly, tiffin, kirana, shiplane]) await processCompany(c);
  await autoDraftReady();
  // One more stays at "Email ready" (not drafted yet), one stays at "Researched", Quillstack stays at "Found".
  await processCompany(medwise);
  await researchCompany(byteforge);

  // Simulate Kartik sending two drafts: Tiffinbox 7 days ago (gets a follow-up), Shiplane 2 days ago (gets a reply).
  const { gmail } = await providers();
  const draftOf = async (companyId) => (await query(`SELECT gmail_draft_id, gmail_thread_id, to_email FROM emails WHERE company_id=$1 AND kind='initial'`, [companyId])).rows[0];
  const t = await draftOf(tiffin);
  const s = await draftOf(shiplane);
  if (t?.gmail_draft_id) await gmail.simulateSend(t.gmail_draft_id, new Date(Date.now() - 7 * 86400_000));
  if (s?.gmail_draft_id) await gmail.simulateSend(s.gmail_draft_id, new Date(Date.now() - 2 * 86400_000));
  await syncGmail();
  if (s?.gmail_thread_id) {
    await gmail.simulateReply(s.gmail_thread_id, { from: s.to_email, text: 'Hi Kartik, thanks for writing. Could you do a 30-minute call on Friday at 4 pm?\n\nPriya' });
  }
  await syncGmail();
  await prepareFollowups();

  // The seed counts as today's daily run, so the worker does not immediately push the demo companies
  // further along and empty the earlier columns. Tomorrow's run happens as normal.
  await query(`INSERT INTO jobs (type, status, dedupe_key, result, finished_at) VALUES ('daily_run', 'done', $1, '{"demo_seed":true}', now())
     ON CONFLICT (dedupe_key) DO NOTHING`, [`daily:${zonedNow(config.tz).date}`]);

  const { rows } = await query('SELECT stage, count(*)::int AS n FROM companies GROUP BY stage ORDER BY stage');
  console.log(`Demo seeded (mock mode). Discovery: ${JSON.stringify({ new: stats.newCompanies, posts: stats.newPosts })}`);
  for (const r of rows) console.log(`  ${r.stage.padEnd(14)} ${r.n}`);
}

main()
  .catch((e) => { console.error(e.stack || e.message); process.exitCode = 1; })
  .finally(() => pool.end());
