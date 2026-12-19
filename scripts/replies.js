// Replies from companies, by hand. Nothing here sends an email.
//   node scripts/replies.js sync                 read Gmail (read-only) and store every reply in full; no drafts, no model calls
//   node scripts/replies.js list                 replies with their kind and state
//   node scripts/replies.js show <replyId>       one reply in full
//   node scripts/replies.js classify <replyId>   sort it into a kind (one Haiku call)
//   node scripts/replies.js draft <replyId>      classify if needed and write the draft (Haiku: draft + fact check)
//   node scripts/replies.js save-own <replyId> <file>   save an answer Kartik wrote as the draft (one fact-check call)
import fs from 'node:fs';
import { pool, query } from '../src/db/pool.js';
import { migrate } from '../src/db/migrate.js';
import { providers } from '../src/providers/index.js';
import { syncReplies, classifyReply, processReply, saveOwnReplyDraft, REPLY_STATE_LABELS } from '../src/pipeline/replies.js';
import { fmtUsd, fmtInr } from '../src/lib/pricing.js';

process.env.SERVICE_NAME ||= 'replies';

async function context(replyId) {
  const { rows: [r] } = await query('SELECT * FROM replies WHERE id = $1', [replyId]);
  if (!r) throw new Error(`No reply ${replyId}`);
  const { rows: [company] } = await query('SELECT * FROM companies WHERE id = $1', [r.company_id]);
  return { r, company };
}

async function main() {
  await migrate();
  const [cmd, a, b] = process.argv.slice(2);
  if (cmd === 'sync') {
    const { gmail } = await providers();
    const st = await gmail.status();
    if (!st.connected) throw new Error('Gmail is not connected');
    const stats = await syncReplies(gmail, {}, { me: st.email });
    console.log(`Stored ${stats.replies} new repl${stats.replies === 1 ? 'y' : 'ies'}.`);
  } else if (cmd === 'list' || !cmd) {
    const { rows } = await query(`SELECT r.id, c.name, r.from_email, r.received_at, r.kind, r.state, length(r.body) AS chars, r.cost_usd::float AS usd
      FROM replies r JOIN companies c ON c.id = r.company_id ORDER BY r.received_at`);
    for (const r of rows) console.log(`${r.id}\t${r.name}\t${r.from_email}\t${r.received_at.toISOString()}\t${r.kind || '-'}\t${REPLY_STATE_LABELS[r.state]}\t${r.chars} chars\t${fmtUsd(r.usd)}`);
    if (!rows.length) console.log('No replies stored.');
  } else if (cmd === 'show') {
    const { r, company } = await context(Number(a));
    console.log(`${company.name} · ${r.from_name || ''} <${r.from_email}> · ${r.received_at.toISOString()} · ${r.kind || 'not sorted'} · ${REPLY_STATE_LABELS[r.state]}\n`);
    console.log(r.body);
  } else if (cmd === 'classify') {
    const ctx = await context(Number(a));
    const { rows: [rb] } = await query('SELECT brief FROM research_briefs WHERE company_id = $1', [ctx.r.company_id]);
    const out = await classifyReply({ ...ctx, brief: rb?.brief || {} });
    await query('UPDATE replies SET kind = $2, classification = $3, cost_usd = cost_usd + $4, updated_at = now() WHERE id = $1', [ctx.r.id, out.json.kind, out.json, out.usd]);
    console.log(JSON.stringify(out.json, null, 2));
    console.log(`Cost: ${fmtUsd(out.usd)} (${fmtInr(out.usd)})`);
  } else if (cmd === 'draft') {
    const out = await processReply(Number(a), { regenerate: true });
    console.log(JSON.stringify(out, null, 2));
  } else if (cmd === 'save-own') {
    const text = fs.readFileSync(b, 'utf8');
    const out = await saveOwnReplyDraft(Number(a), text);
    console.log(JSON.stringify({ emailId: out.emailId, needsReview: out.needsReview, rules: out.rules.issues, facts: out.checker.issues, fillIn: out.checker.fill_in, usd: out.usd }, null, 2));
    console.log(`Cost: ${fmtUsd(out.usd)} (${fmtInr(out.usd)})`);
  } else {
    throw new Error(`Unknown command ${cmd}`);
  }
}

main().catch((err) => { console.error(err.message); process.exitCode = 1; }).finally(() => pool.end());
