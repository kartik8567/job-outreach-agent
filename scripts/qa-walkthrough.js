// Scripted walk-through of the whole app, the way the QA pass clicks through it: sign-in, Today, Run now and the
// live panel, the review queue (send, send twice, skip, undo), Emails counts, Add company, Settings validation,
// follow-ups, Activity and error messages. It sends and runs things, so it only runs against an app in MOCK_MODE
// (mock LLM, mock Gmail): nothing real is sent and nothing is spent.
// Usage: node scripts/qa-walkthrough.js <env file with ADMIN_PASSWORD> [base url, default http://127.0.0.1:8219]
import fs from 'node:fs';
const BASE = process.argv[3] || 'http://127.0.0.1:8219';
const health = await (await fetch(`${BASE}/healthz`)).json();
if (!health.mock) { console.error('Refusing: this app is not in MOCK_MODE. The walk-through sends emails and runs the pipeline.'); process.exit(2); }
const env = fs.readFileSync(process.argv[2], 'utf8');
const PW = (env.match(/^ADMIN_PASSWORD=(.*)$/m) || [])[1]?.trim();
if (!PW) { console.error('No ADMIN_PASSWORD in that env file.'); process.exit(2); }
const results = [];
const check = (area, name, pass, detail = '') => { results.push({ area, name, pass: !!pass, detail: String(detail).slice(0, 300) }); };
let cookie = '';
const call = async (method, path, body, { auth = true, manual = true } = {}) => {
  const r = await fetch(BASE + path, { method, redirect: manual ? 'manual' : 'follow', headers: { ...(auth && cookie ? { cookie } : {}), 'x-requested-with': 'fetch', ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  let json = null; try { json = await r.clone().json(); } catch {}
  return { status: r.status, json, headers: r.headers };
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const timed = async (fn) => { const t = Date.now(); const out = await fn(); return [out, Date.now() - t]; };

// ---- login / logout / session
{
  const bad = await call('POST', '/api/login', { password: 'wrong-password' }, { auth: false });
  check('Login', 'wrong password is refused (401), page says "That password is not right."', bad.status === 401, bad.status);
  const page = await call('GET', '/review', null, { auth: false });
  check('Login', 'a page without a session redirects to /login and remembers the page', page.status === 302 && /\/login\?next=%2Freview/.test(page.headers.get('location')), page.headers.get('location'));
  const ok = await call('POST', '/api/login', { password: PW }, { auth: false });
  cookie = ok.headers.get('set-cookie').split(';')[0];
  check('Login', 'right password signs in', ok.status === 200);
  const api = await call('GET', '/api/home', null, { auth: false });
  check('Login', 'API without a session: 401 JSON (the page sends you to /login?expired=1&next=...)', api.status === 401 && api.json?.error, JSON.stringify(api.json));
  const csrf = await fetch(BASE + '/api/run', { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: '{"type":"pipeline"}' });
  check('Login', 'a state-changing call without the app header is refused (CSRF)', csrf.status === 403, csrf.status);
}

// ---- speed
for (const p of ['/api/home', '/api/run/live', '/api/emails', '/api/review/queue', '/api/settings', '/api/activity?days=14', '/api/companies/1']) {
  const [r, ms] = await timed(() => call('GET', p));
  check('Speed', `${p} answers in under 1 s`, r.status === 200 && ms < 1000, `${r.status} in ${ms} ms`);
}

// ---- Today counts vs Emails tabs
const home = (await call('GET', '/api/home')).json;
const emails = (await call('GET', '/api/emails')).json;
check('Today', 'Review button count = To review + Needs a small fix (first emails)', home.review.queue === (await call('GET', '/api/review/queue')).json.queue.length, home.review.queue);
check('Emails', 'Today counts = Emails tab counts', JSON.stringify(home.review.counts) === JSON.stringify(emails.counts), JSON.stringify(emails.counts));
check('Emails', 'tab labels are plain words', emails.labels.fix === 'Needs a small fix' && emails.labels.skipped === 'Not a fit', JSON.stringify(emails.labels));
check('Today', 'no website tasks in To do', !home.needs.some((n) => n.kind === 'website'));
check('Today', 'In progress groups present', ['waiting', 'website', 'noEmail', 'notFit'].every((k) => Array.isArray(home.inProgress[k])));
check('Today', 'Not a fit rows each carry a one-line reason', home.inProgress.notFit.every((x) => x.detail), JSON.stringify(home.inProgress.notFit.map((x) => x.detail)));

// ---- Run now -> live panel -> summary
{
  const r1 = (await call('POST', '/api/run', { type: 'pipeline', limit: 3 })).json;
  const r2 = (await call('POST', '/api/run', { type: 'pipeline', limit: 3 })).json;
  check('Run', 'Run now queues one run; a second press shows the same run', r1.job && r2.already && r2.job === r1.job, JSON.stringify([r1, r2]));
  const first = (await call('GET', '/api/run/live')).json;
  check('Run', 'the panel shows at once (queued or running)', first.active && first.show, first.label);
  const states = new Set();
  let last = first;
  for (let i = 0; i < 60; i++) {
    last = (await call('GET', '/api/run/live')).json;
    for (const s of last.steps || []) states.add(`${s.key}:${s.state}`);
    if (!last.active) break;
    await sleep(1000);
  }
  check('Run', 'every step was seen running or done, and the run finished', !last.active && ['discover', 'icp', 'research', 'write'].every((k) => states.has(`${k}:done`)), [...states].join(' '));
  check('Run', 'finish summary in plain words with a review button count', /^Done in /.test(last.summary?.line || '') && typeof last.reviewCount === 'number', last.summary?.line);
  check('Run', 'latest actions are plain sentences (no internal names)', (last.feed || []).every((f) => !/_/.test(f.text)), JSON.stringify((last.feed || []).slice(0, 3).map((f) => f.text)));
}

// ---- Review queue: open, edit, send (mock), next, skip + undo
{
  const q = (await call('GET', '/api/review/queue')).json.queue;
  check('Review', 'queue has emails to review', q.length > 0, q.length);
  const first = q[0];
  const company = (await call('GET', `/api/companies/${first.company_id}`)).json;
  const e = company.emails.find((x) => x.id === first.id);
  const v = company.send?.[e.id] || company.sendView || {};
  check('Review', 'company data for the review screen loads with rules and send state', !!e && !!e.rules, Object.keys(company).join(','));
  const edited = await call('PUT', `/api/emails/${e.id}`, { subject: e.subject, body: e.body });
  if (e.status === 'drafted') check('Review', 'editing an email that is already a Gmail draft says to edit it in Gmail (409, not a crash)', edited.status === 409 && /Gmail/.test(edited.json?.error || ''), `${edited.status} ${edited.json?.error}`);
  else check('Review', 'saving an edit works', edited.status === 200, edited.status);
  const readyOne = (await call('GET', '/api/emails')).json.rows.find((r) => r.status === 'ready' && !r.sent_at);
  if (readyOne) {
    const full = (await call('GET', `/api/companies/${readyOne.company_id}`)).json.emails.find((x) => x.id === readyOne.id);
    const ed = await call('PUT', `/api/emails/${readyOne.id}`, { subject: full.subject, body: full.body.replace('Hi ', 'Hello ') });
    check('Review', 'editing an unsent email saves and re-runs the rules', ed.status === 200 && ed.json.email?.rules, ed.status);
    const empty = await call('PUT', `/api/emails/${readyOne.id}`, { subject: '', body: '' });
    check('Review', 'an empty edit is refused with a plain message', empty.status === 400, empty.json?.error);
  }
  const send = await call('POST', `/api/emails/${e.id}/send`);
  check('Review', 'Send (mock Gmail) sends or queues the email', send.status === 200 && (send.json.sent || send.json.queued), JSON.stringify(send.json));
  const again = await call('POST', `/api/emails/${e.id}/send`);
  check('Review', 'pressing Send again does not send twice', again.status !== 200 || again.json.already || again.json.queued, JSON.stringify(again.json));
  const q2 = (await call('GET', '/api/review/queue')).json.queue;
  check('Review', 'the sent email left the queue; the next one is first', !q2.some((x) => x.id === e.id), q2.map((x) => x.company).join(', '));
  if (q2[0]) {
    const sk = await call('POST', `/api/companies/${q2[0].company_id}/skip`);
    const q3 = (await call('GET', '/api/review/queue')).json.queue;
    check('Review', 'Skip removes it from the queue', sk.status === 200 && !q3.some((x) => x.id === q2[0].id));
    const un = await call('POST', `/api/companies/${q2[0].company_id}/unskip`);
    const q4 = (await call('GET', '/api/review/queue')).json.queue;
    check('Review', 'Undo brings it back', un.status === 200 && q4.some((x) => x.id === q2[0].id));
  }
}

// ---- Duplicate guard via Add company
{
  const sent = (await call('GET', '/api/emails?tab=sent')).json.rows[0];
  if (sent) {
    const c = (await call('GET', `/api/companies/${sent.company_id}`)).json.company;
    const add = await call('POST', '/api/companies', { name: `${c.name}`, website: `https://${c.domain}` });
    check('Add company', 'adding a company you already emailed says so (no new company, no new email)', add.json?.contacted && /Already emailed/.test(add.json.message || ''), JSON.stringify(add.json));
  }
  const fresh = await call('POST', '/api/companies', { name: 'Qa Fresh Labs', website: 'https://qafreshlabs.example' });
  check('Add company', 'adding a new company by name + website works', fresh.status === 201 && fresh.json.created, JSON.stringify(fresh.json));
  const junk = await call('POST', '/api/companies', { name: 'Edit alert', website: 'https://editalert.example' });
  check('Add company', 'a junk name is refused with a plain message', junk.status >= 400 && /not a company name/.test(junk.json?.error || ''), JSON.stringify(junk.json));
  const bad = await call('POST', '/api/companies', { name: 'X Labs', website: 'not a url' });
  check('Add company', 'a bad website gives a plain message', bad.status >= 400 && bad.json?.error && !/stack|TypeError/.test(bad.json.error), JSON.stringify(bad.json));
}

// ---- Settings validation
{
  const s = (await call('GET', '/api/settings')).json;
  const cases = [
    [{ sendCapPerDay: 30 }, 'send limit over 25'],
    [{ dailyLimit: 99 }, 'companies per day over 50'], [{ targetRoles: '' }, 'empty target roles'], [{ followupDays: 1 }, 'follow-up under 2 days'],
    [{ scheduleTime: '25:00' }, 'bad run time'],
    [{ dailyBudgetUsd: -1 }, 'negative budget'],
    [{ icpThreshold: 150 }, 'fit score over 100'],
  ];
  for (const [body, label] of cases) {
    const r = await call('PUT', '/api/settings', body);
    check('Settings', `${label} is refused with a plain message`, r.status === 400 && r.json?.error && r.json.error.length < 160, `${r.status} ${r.json?.error}`);
  }
  const ok = await call('PUT', '/api/settings', { scheduleTime: s.settings?.scheduleTime || '09:00' });
  check('Settings', 'a valid save is accepted', ok.status === 200, ok.status);
}

// ---- Follow-up due after 6 days (mock clock) and replies
{
  const drafted = (await call('GET', '/api/emails')).json.rows.find((r) => r.status === 'drafted' && r.kind === 'initial');
  if (drafted) {
    await call('POST', `/api/mock/emails/${drafted.id}/simulate-send`, { daysAgo: 7 });
    await sleep(4000);
    const rows = (await call('GET', '/api/emails')).json.rows;
    const r = rows.find((x) => x.id === drafted.id);
    check('Emails', 'an email sent 7 days ago with no reply shows "Follow-up due"', r?.tab === 'followup' || rows.some((x) => x.company_id === drafted.company_id && x.kind === 'followup'), `${r?.tab} ${r?.reason || ''}`);
    check('Emails', 'Sent rows show the time and the address', r?.sent_at && r?.to_email, `${r?.sent_at} ${r?.to_email}`);
  }
}

// ---- Activity readable
{
  const a = (await call('GET', '/api/activity?days=14')).json;
  const labels = [...new Set(a.days.flatMap((d) => d.items.map((i) => i.label)))];
  check('Activity', 'Activity labels are plain words (distinct labels listed)', labels.every((t) => !/_/.test(t) && /^[A-Z]/.test(t)), JSON.stringify(labels));
}

// ---- Errors in plain words
{
  const live = (await call('GET', '/api/run/live')).json;
  check('Errors', 'live panel reports the worker state', typeof live.worker?.alive === 'boolean');
  const nf = await call('GET', '/api/companies/999999');
  check('Errors', 'a missing company is a plain 404 message', nf.status === 404 && nf.json?.error, JSON.stringify(nf.json));
}

const failed = results.filter((r) => !r.pass);
console.log(JSON.stringify({ total: results.length, failed: failed.length, results }, null, 1));
