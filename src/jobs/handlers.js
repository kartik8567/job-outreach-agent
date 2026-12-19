// What each job type does. Shared by the worker and the dashboard's "run now" buttons.
import { runPipeline, processCompany, deepResearch } from '../pipeline/run.js';
import { discover } from '../pipeline/discover.js';
import { syncGmail, prepareFollowups } from '../pipeline/tracker.js';
import { autoDraftReady } from '../pipeline/drafts.js';
import { runQueuedSend } from '../pipeline/send.js';
import { progressReporter } from '../pipeline/progress.js';

export const handlers = {
  // The scheduled 9:00 run: discover, research + contact + write for up to DAILY_LIMIT, sync Gmail, follow-ups.
// ctx.jobId ties the live progress (Today's run panel) to the job row.
  daily_run: (_p, ctx = {}) => runPipeline({ progress: progressReporter(ctx.jobId) }),
  pipeline: (p, ctx = {}) => runPipeline({ limit: p.limit, withDiscover: p.discover !== false, progress: progressReporter(ctx.jobId) }),
  discover: () => discover(),
  process_company: async (p) => ({ stage: await processCompany(p.companyId), drafts: await autoDraftReady() }),
  deep_research: async (p) => ({ ...(await deepResearch(p.companyId)), drafts: await autoDraftReady() }),
  sync_gmail: async () => ({ sync: await syncGmail(), followups: await prepareFollowups() }),
  // Only emails Kartik pressed Send on (send_requested_at set) and that were queued for the 4-minute gap.
  send_email: (p) => runQueuedSend(p),
};
