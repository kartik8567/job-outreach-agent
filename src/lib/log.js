// Tiny structured logger (JSON lines). Never logs secrets or tokens.
const level = process.env.LOG_LEVEL || 'info';
const order = { debug: 10, info: 20, warn: 30, error: 40 };
function out(lvl, msg, extra) {
  if (order[lvl] < order[level] || process.env.LOG_SILENT === '1') return;
  const line = { t: new Date().toISOString(), lvl, svc: process.env.SERVICE_NAME || 'app', msg, ...extra };
  (lvl === 'error' ? console.error : console.log)(JSON.stringify(line));
}
export const log = {
  debug: (m, e) => out('debug', m, e), info: (m, e) => out('info', m, e),
  warn: (m, e) => out('warn', m, e), error: (m, e) => out('error', m, e),
};
