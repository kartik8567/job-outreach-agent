// Today: replies first, one main button (Review N emails), the live run panel, one quiet status line, then three tabs
// (To do, Sent, Replies) and a short "In progress" list in plain words. The full board is on /board.
import { el, icon, api, header, modeChips, badge, toast, act, confirmDialog, formDialog, skeleton, emptyState, pageHeader, usd, inr, fmtTime, fmtDate, rel, withBusy, revealOnce, hostOf, setRunPill } from './app.js?v=20261219c';

const chips = header('home', { livePill: false });
const main = document.getElementById('main');
let data = null;
let live = null;
let lastJson = '';
let tab = ['todo', 'sent', 'replies'].includes(location.hash.slice(1)) ? location.hash.slice(1) : 'todo';
let starting = false; // Run now was pressed and the first live answer has not come back yet

function skeletonPage() {
  main.replaceChildren(
    el('div', { class: 'page-header' }, el('div', { class: 'skel line', style: 'width:180px;height:26px' }), el('div', { class: 'skel line', style: 'width:260px' })),
    el('div', { class: 'card card-body' }, el('div', { class: 'skel line w-60' }), el('div', { class: 'skel line w-40' })),
    el('div', { class: 'card card-body mt-3' }, skeleton('line', 4)),
  );
}

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

// ---------- replies: always first, highlighted
const REPLY_LINE = {
  draft_ready: 'your draft is ready', new: 'writing your draft', error: 'the draft could not be written',
  no_reply_needed: 'no reply needed', sent: 'your answer was sent', answered_in_gmail: 'you answered in Gmail', superseded: 'they wrote again',
};
function repliesBlock(h) {
  if (!h.replies?.length) return null;
  return el('div', { class: 'replies mb-3' }, h.replies.map((r) => {
    const ready = r.state === 'draft_ready' && r.draft_email_id;
    return el('div', { class: `card card-reply mb-2${ready ? ' card-reply-ready' : ''}` }, el('div', { class: 'card-body d-flex align-items-start gap-3' },
      el('span', { class: 'avatar avatar-sm bg-teal-lt', 'aria-hidden': 'true' }, icon('reply')),
      el('div', { class: 'min-w-0 flex-fill' },
        el('div', { class: 'fw-bold' }, `${r.name} replied${r.state ? `: ${REPLY_LINE[r.state] || r.state_label}` : ''}`,
          r.at ? el('span', { class: 'text-secondary fw-normal small ms-2', text: rel(r.at) }) : null,
          r.kind_label ? el('span', { class: 'badge bg-teal-lt ms-2', text: r.kind_label }) : null),
        r.snippet ? el('div', { class: 'text-secondary reply-snippet', text: r.snippet }) : el('div', { class: 'text-secondary', text: 'Open Gmail to read it.' })),
      ready ? el('a', { class: 'btn btn-teal text-nowrap flex-shrink-0', href: `/review#${r.draft_email_id}` }, icon('eye'), 'Review reply')
        : el('a', { class: 'btn btn-teal', href: `/company/${r.id}` }, 'Open')));
  }));
}

// ---------- the one main action
function mainAction(h) {
  const q = h.review?.queue || 0;
  const c = h.review?.counts || {};
  const left = h.send ? Math.max(0, h.send.cap - h.send.sentToday) : null;
  if (q) {
    const parts = [];
    if (c.review) parts.push(`${c.review} to read`);
    if (c.fix) parts.push(`${c.fix} need${c.fix === 1 ? 's' : ''} a small fix`);
    if (left != null) parts.push(`${left} send${left === 1 ? '' : 's'} left today`);
    return el('div', { class: 'card main-action mb-3' }, el('div', { class: 'card-body d-flex flex-wrap align-items-center gap-3' },
      el('a', { class: 'btn btn-primary btn-lg', href: '/review', id: 'review-btn' }, icon('eye'), `Review ${plural(q, 'email', 'emails')}`),
      el('div', { class: 'text-secondary', text: parts.join(' · ') })));
  }
  const runActive = live?.active || starting;
  return el('div', { class: 'card main-action mb-3' }, el('div', { class: 'card-body d-flex flex-wrap align-items-center gap-3' },
    el('div', { class: 'flex-fill min-w-0' },
      el('div', { class: 'fw-bold', text: 'Nothing to review right now' }),
      el('div', { class: 'text-secondary', text: runActive ? 'A run is going on; new emails show up here as soon as they are written.' : `New emails show up here after a run. The next one starts ${rel(h.run.nextRunAt)}.` })),
    runActive ? null : el('button', { type: 'button', class: 'btn btn-primary', onclick: (e) => runNow(e.currentTarget) }, icon('play'), 'Run now')));
}

// ---------- live run panel
const STEP_ICON = { done: ['circleCheck', 'text-green'], running: [null, 'text-blue'], waiting: ['dot', 'text-secondary'], failed: ['circleX', 'text-red'] };
function elapsed(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m} min ${s % 60} s` : `${Math.floor(m / 60)} h ${m % 60} min`;
}
const dismissKey = (id) => `runDismissed:${id}`;

function livePanel() {
  const L = live;
  if (starting && !L?.active) {
    return el('div', { class: 'card run-panel mb-3', id: 'run' }, el('div', { class: 'card-body d-flex align-items-center gap-2' },
      el('span', { class: 'spinner-border spinner-border-sm text-blue', 'aria-hidden': 'true' }), el('span', { class: 'fw-medium', text: 'Starting the run…' })));
  }
  if (!L?.show) return null;
  if (!L.job && L.companies?.length) {
    return el('div', { class: 'card run-panel mb-3', id: 'run' }, el('div', { class: 'card-header' },
      el('span', { class: 'spinner-border spinner-border-sm text-blue me-2', 'aria-hidden': 'true' }),
      el('h3', { class: 'card-title', text: `Working on ${L.companies.map((c) => c.name).filter(Boolean).join(', ') || 'a company'}` })),
    feedList(L.feed));
  }
  if (!L.job) return null;
  const j = L.job;
  const done = j.status === 'done';
  if (done && sessionStorage.getItem(dismissKey(j.id))) return null;
  const title = j.status === 'queued' ? (L.worker.alive ? 'Starting the run' : 'Run waiting for the worker') : j.status === 'running' ? 'Run in progress' : j.status === 'failed' ? 'The run stopped' : 'Run finished';
  const head = el('div', { class: 'card-header' },
    j.status === 'running' || (j.status === 'queued' && L.worker.alive) ? el('span', { class: 'spinner-border spinner-border-sm text-blue me-2', 'aria-hidden': 'true' })
      : icon(done ? 'circleCheck' : 'alert', `icon me-2 ${done ? 'text-green' : 'text-yellow'}`),
    el('h3', { class: 'card-title', text: title }),
    el('div', { class: 'card-actions d-flex align-items-center gap-2' },
      j.startedAt ? el('span', { class: 'text-secondary small', id: done ? null : 'run-elapsed', text: done ? `took ${elapsed(j.elapsedMs)}` : elapsed(j.elapsedMs + (Date.now() - (L._at || Date.now()))) }) : null,
      done || j.status === 'failed' ? el('button', { type: 'button', class: 'btn-close', 'aria-label': 'Hide', onclick: () => { sessionStorage.setItem(dismissKey(j.id), '1'); renderLive(); } }) : null));
  const steps = el('ol', { class: 'run-steps' }, L.steps.map((s) => {
    const [ic, cls] = STEP_ICON[s.state] || STEP_ICON.waiting;
    return el('li', { class: `run-step is-${s.state}` },
      s.state === 'running' && !done ? el('span', { class: 'spinner-border spinner-border-sm text-blue', 'aria-hidden': 'true' }) : icon(ic || 'dot', `icon ${cls}`),
      el('span', { class: 'run-step-label', text: s.label }),
      s.detail ? el('span', { class: 'text-secondary small', text: s.detail }) : null);
  }));
  const body = el('div', { class: 'card-body' },
    L.problem ? el('div', { class: 'alert alert-warning py-2 mb-3', role: 'alert', text: L.problem }) : null,
    done && L.summary ? el('div', { class: 'run-summary mb-3' }, el('div', { class: 'fw-bold', text: L.summary.line }),
      L.reviewCount ? el('a', { class: 'btn btn-primary mt-2', href: '/review' }, icon('eye'), `Start reviewing (${L.reviewCount})`) : null) : null,
    steps,
    L.current?.name || L.current?.doing ? el('div', { class: 'run-now small mt-2' }, el('span', { class: 'text-secondary', text: 'Now: ' }), `${L.current.doing || 'Working on'}${L.current.name ? ` ${L.current.name}` : ''}`) : null);
  return el('div', { class: `card run-panel mb-3${done ? ' is-done' : ''}`, id: 'run', 'aria-live': 'polite' }, head, body, feedList(L.feed));
}

function feedList(feed) {
  if (!feed?.length) return null;
  const TONE = { good: 'text-green', bad: 'text-red', muted: 'text-secondary', progress: 'text-blue', neutral: '' };
  return el('div', { class: 'card-footer run-feed' }, el('div', { class: 'small fw-medium mb-1', text: 'Latest' }),
    el('ul', { class: 'list-unstyled mb-0' }, feed.map((f) => el('li', { class: 'd-flex gap-2' },
      el('span', { class: 'text-secondary feed-time', text: fmtTime(f.at) }),
      f.companyId ? el('a', { class: `feed-text ${TONE[f.tone] || ''}`, href: `/company/${f.companyId}`, text: f.text }) : el('span', { class: `feed-text ${TONE[f.tone] || ''}`, text: f.text })))));
}

function renderLive() {
  const box = document.getElementById('live');
  if (!box) return;
  const p = livePanel();
  box.replaceChildren(...(p ? [p] : []));
}

// ---------- quiet status line
function statusLine(h) {
  const next = new Date(h.run.nextRunAt);
  const dueNow = next.getTime() <= Date.now() + 60_000;
  const parts = [
    `Next run ${dueNow ? 'due now' : `${next.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })}, ${fmtTime(next)}`}`,
    h.send ? `Sent today ${h.send.sentToday} of ${h.send.cap}${h.send.queued ? ` (${h.send.queued} queued)` : ''}` : null,
  ].filter(Boolean);
  const over = h.spend.dailyBudgetUsd > 0 && h.spend.todayUsd > h.spend.dailyBudgetUsd;
  const spent = el('span', { class: over ? 'text-danger fw-medium' : null, title: `Your daily budget is ${usd(h.spend.dailyBudgetUsd)} (Settings)` },
    `Spent today ${usd(h.spend.todayUsd)} (${inr(h.spend.todayUsd, h.spend.usdToInr)})${over ? `, over your ${usd(h.spend.dailyBudgetUsd)} budget` : ''}`);
  return el('div', { class: 'status-line text-secondary small mb-3' }, parts.join(' · '), ' · ', spent,
    el('span', { class: 'ms-auto d-flex gap-3' }, el('a', { href: '/board', text: 'Full board' }), el('a', { href: '/activity', text: 'Activity' })));
}

function alerts(h) {
  const out = [];
  if (h.send?.paused) {
    out.push(el('div', { class: 'alert alert-danger', role: 'alert' }, el('div', { class: 'fw-bold', text: 'Sending is paused' }),
      el('div', { text: `${h.send.paused.reason || 'A bounce was detected'}. Nothing is sent until you resume it in Settings.` }),
      el('a', { class: 'btn btn-sm mt-2', href: '/settings#sending' }, 'Open Settings')));
  }
  if (!h.worker.alive) {
    out.push(el('div', { class: 'alert alert-warning', role: 'alert' }, el('div', { class: 'fw-bold', text: 'The worker is not running' }),
      el('div', { text: 'Daily runs and queued sends wait until it starts. Start it with: docker compose up -d worker' })));
  }
  if (!h.key.mock && !h.key.set) {
    out.push(el('div', { class: 'alert alert-warning', role: 'alert' }, el('div', { class: 'fw-bold', text: 'The Claude API key is not set' }),
      el('div', { text: 'Runs cannot check, research or write emails without it. Add ANTHROPIC_API_KEY to .env, then restart the app and worker.' })));
  } else if (h.key.problem) {
    out.push(el('div', { class: 'alert alert-danger', role: 'alert' }, el('div', { class: 'fw-bold', text: 'The Claude API stopped working' }),
      el('div', { text: `${h.key.problem} Runs will fail until this is fixed.` })));
  }
  if (!h.gmail.connected && h.mode !== 'mock') {
    out.push(el('div', { class: 'alert alert-warning', role: 'alert' }, el('div', { class: 'fw-bold', text: 'Gmail is not connected' }),
      el('div', { text: 'Emails cannot be sent until you connect it.' }), el('a', { class: 'btn btn-sm mt-2', href: '/settings#gmail' }, 'Connect Gmail')));
  }
  return out;
}

// ---------- tabs: To do, Sent, Replies
const NEED_ICON = { reply: 'reply', check: 'eye', review: 'mail', followup: 'reply', error: 'alert' };
function tabs(h) {
  const todo = h.needs.filter((n) => n.kind !== 'reply');
  const sent = (h.emails || []).filter((m) => ['sent', 'followup', 'bounced', 'queued'].includes(m.tab)).sort((a, b) => new Date(b.sent_at || b.scheduled_at || 0) - new Date(a.sent_at || a.scheduled_at || 0));
  const replies = h.replies || [];
  const T = [['todo', 'To do', todo.length], ['sent', 'Sent', sent.length], ['replies', 'Replies', replies.length]];
  const nav = el('ul', { class: 'nav nav-tabs card-header-tabs', role: 'tablist' }, T.map(([k, label, n]) => el('li', { class: 'nav-item', role: 'presentation' },
    el('a', { class: `nav-link${tab === k ? ' active' : ''}`, href: `#${k}`, role: 'tab', 'aria-selected': String(tab === k),
      onclick: (e) => { e.preventDefault(); tab = k; history.replaceState(null, '', `#${k}`); render(data); } }, label, el('span', { class: 'badge bg-secondary-lt ms-2', text: n })))));
  let body;
  if (tab === 'todo') {
    body = todo.length ? el('div', { class: 'list-group list-group-flush needs' }, todo.map((n) => el('div', { class: 'list-group-item' },
      el('span', { class: `avatar avatar-sm bg-${n.kind === 'error' ? 'red' : n.kind === 'check' ? 'orange' : 'blue'}-lt`, 'aria-hidden': 'true' }, icon(NEED_ICON[n.kind] || 'dot')),
      el('div', { class: 'min-w-0' }, el('div', { class: 't trunc', title: n.title }, el('a', { href: `/company/${n.companyId}`, text: n.title })),
        el('div', { class: 'd trunc', title: n.detail || '', text: n.detail || '' })),
      n.action.href ? el('a', { class: 'btn btn-sm', href: n.action.href }, n.action.label)
        : el('button', { type: 'button', class: 'btn btn-sm', onclick: (e) => retry(e.currentTarget, n) }, icon('refresh'), n.action.label))))
      : emptyState({ iconName: 'circleCheck', title: 'Nothing to do', text: live?.active ? 'A run is going on. Emails show up here when they are written.' : `The next run starts ${rel(h.run.nextRunAt)}.` });
  } else if (tab === 'sent') {
    body = sent.length ? el('div', { class: 'list-group list-group-flush needs' }, sent.map((m) => el('div', { class: 'list-group-item' },
      el('span', { class: `avatar avatar-sm bg-${m.tab === 'bounced' ? 'red' : m.tab === 'queued' ? 'yellow' : 'green'}-lt`, 'aria-hidden': 'true' }, icon(m.tab === 'queued' ? 'clock' : 'send')),
      el('div', { class: 'min-w-0' }, el('div', { class: 't trunc' }, el('a', { href: `/company/${m.company_id}`, text: m.company }), m.kind === 'followup' ? el('span', { class: 'text-secondary', text: ' (follow-up)' }) : null),
        el('div', { class: 'd trunc', text: m.tab === 'queued' ? `Sending at ${fmtTime(m.scheduled_at)} to ${m.to_email}` : `${fmtDate(m.sent_at)} to ${m.to_email}` })),
      m.tab === 'followup' ? badge('azure', 'Follow-up due') : m.tab === 'bounced' ? badge('red', 'Bounced') : m.tab === 'queued' ? badge('yellow', 'Queued') : badge('secondary', 'Waiting for a reply'))))
      : emptyState({ iconName: 'send', title: 'Nothing sent yet', text: 'Emails you send show up here with the time and the address.' });
  } else {
    body = replies.length ? el('div', { class: 'list-group list-group-flush needs' }, replies.map((r) => el('div', { class: 'list-group-item' },
      el('span', { class: 'avatar avatar-sm bg-teal-lt', 'aria-hidden': 'true' }, icon('reply')),
      el('div', { class: 'min-w-0' }, el('div', { class: 't' }, el('a', { href: `/company/${r.id}`, text: `${r.name} replied` })),
        el('div', { class: 'd', text: r.snippet || 'Open Gmail to read it.' })),
      el('a', { class: 'btn btn-sm', href: `/company/${r.id}` }, 'Open'))))
      : emptyState({ iconName: 'reply', title: 'No replies yet', text: 'When a company writes back, it shows up here and at the top of Today.' });
  }
  return el('div', { class: 'card mb-3' }, el('div', { class: 'card-header' }, nav), body);
}

async function retry(btn, n) {
  const out = await act(btn, 'Starting', () => api('POST', n.action.api), { ok: (r) => (r.via === 'worker' ? `${n.name} queued for the worker` : `Working on ${n.name} now`), fail: 'Could not retry' });
  if (out) { loadLive(); setTimeout(load, 1500); }
}

// ---------- in progress, in plain words
function group(title, items, row, { open = false, hint = null } = {}) {
  if (!items.length) return null;
  return el('details', { class: 'progress-group', open },
    el('summary', {}, el('span', { class: 'fw-medium', text: `${title} (${items.length})` }), hint ? el('span', { class: 'text-secondary small ms-2', text: hint }) : null),
    el('ul', { class: 'list-unstyled progress-items' }, items.slice(0, 60).map(row), items.length > 60 ? el('li', { class: 'text-secondary small', text: `and ${items.length - 60} more on the full board` }) : null));
}
const nameLink = (x) => el('a', { href: `/company/${x.id}`, text: x.name });

async function useWebsite(btn, c, url) {
  const out = await act(btn, 'Saving', async () => { await api('POST', `/api/companies/${c.id}/website`, { website: url }); return api('POST', `/api/companies/${c.id}/process`); },
    { ok: `${hostOf(url)} saved for ${c.name}. Research has started.`, fail: 'Could not save the website' });
  if (out) { loadLive(); setTimeout(load, 800); }
}

function inProgress(h) {
  const g = h.inProgress;
  if (!g) return null;
  const blocks = [
    g.working.length ? el('div', { class: 'progress-working mb-2' }, el('span', { class: 'spinner-border spinner-border-sm text-blue me-2', 'aria-hidden': 'true' }),
      'Working on now: ', g.working.map((x, i) => [i ? ', ' : '', nameLink(x), ` (${x.doing.toLowerCase()})`])) : null,
    group('Waiting to be checked', g.waiting, (x) => el('li', {}, nameLink(x)), { hint: 'the next run checks if they fit you' }),
    group('Researched, looking for an email address', g.researched, (x) => el('li', {}, nameLink(x))),
    group('Writing the email', g.writing, (x) => el('li', {}, nameLink(x))),
    group('Couldn\'t find a website', g.website, (x) => el('li', { class: 'mb-2' }, nameLink(x),
      x.candidates.length ? el('div', { class: 'btn-list mt-1' }, x.candidates.map((c) => el('button', { type: 'button', class: 'btn btn-sm', title: c.why || '', onclick: (e) => useWebsite(e.currentTarget, x, c.url) }, icon('globe'), `Use ${hostOf(c.url)}`)),
        el('a', { class: 'btn btn-sm btn-ghost-secondary', href: `/company/${x.id}` }, 'Type it'))
        : el('div', { class: 'small text-secondary' }, 'No good guesses. ', el('a', { href: `/company/${x.id}`, text: 'Type the website' }))), { hint: 'one click to pick it' }),
    group('No email address found', g.noEmail, (x) => el('li', {}, nameLink(x), x.careers_url ? [' · ', el('a', { href: x.careers_url, target: '_blank', rel: 'noopener noreferrer', text: 'apply on their careers page' })] : null)),
    group('Not a fit', g.notFit, (x) => el('li', { class: 'trunc' }, nameLink(x), el('span', { class: 'text-secondary small', text: ` · ${x.label && x.label !== 'Not a fit' ? `${x.label}: ` : ''}${x.detail || ''}` }))),
  ].filter(Boolean);
  if (!blocks.length) return null;
  return el('div', { class: 'card mb-3' }, el('div', { class: 'card-header' }, el('h3', { class: 'card-title', text: 'In progress' }),
    el('div', { class: 'card-actions' }, el('a', { class: 'small', href: '/board', text: 'See the full board' }))),
  el('div', { class: 'card-body' }, blocks));
}

// ---------- actions
async function runNow(btn) {
  const h = data;
  const n = h.run.leftToday || h.run.dailyLimit;
  const est = (h.spend.avgPerCompanyUsd || 0.04) * n;
  const ok = await confirmDialog({
    title: `Find and write to up to ${n} compan${n === 1 ? 'y' : 'ies'} now?`,
    body: h.key.mock ? 'Demo mode: nothing real is called.' : `This uses the Claude API (at most about ${usd(est)}, ${inr(est, h.spend.usdToInr)}). Emails wait for you to read them; nothing is sent until you press Send.`,
    confirm: 'Run now',
  });
  if (!ok) return;
  starting = true;
  renderLive();
  render(data);
  document.getElementById('live')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  try {
    const r = await api('POST', '/api/run', { type: 'pipeline', limit: n });
    if (r.already) toast('A run is already going on; showing it.', { tone: 'info' });
  } catch (err) {
    starting = false;
    toast(`Could not start the run: ${err.message}`, { tone: 'bad' });
  }
  await loadLive();
  render(data);
}

function addCompany() {
  formDialog({
    title: 'Add a company',
    intro: 'Paste the company\'s own website (not a job board link). It is checked against companies you already emailed.',
    submit: 'Add company',
    fields: [
      { name: 'name', label: 'Company name', required: true },
      { name: 'website', label: 'Website', placeholder: 'https://company.com', required: true },
      { name: 'jobUrl', label: 'Job post link', type: 'url', help: 'Optional' },
      { name: 'jobTitle', label: 'Job title', help: 'Optional, e.g. Backend Developer' },
      { name: 'process', label: 'Research it and write the email now', type: 'checkbox', value: true },
    ],
    onSubmit: async (v) => {
      const r = await api('POST', '/api/companies', { name: v.name, website: v.website, jobUrl: v.jobUrl || undefined, jobTitle: v.jobTitle || undefined });
      if (r.contacted) { toast(r.message || `You already emailed ${r.contacted.company}`, { tone: 'info' }); setTimeout(() => { location.href = `/company/${r.id}`; }, 900); return; }
      if (v.process && r.created) await api('POST', `/api/companies/${r.id}/process`);
      toast(r.created ? `${v.name} added${v.process ? '. Research has started.' : ''}` : `${v.name} was already in your list`);
      setTimeout(() => { location.href = `/company/${r.id}`; }, 600);
    },
  });
}

function render(h) {
  const q = h.review?.queue || 0;
  const r = h.replies?.length || 0;
  const subtitle = [r ? `${plural(r, 'reply', 'replies')} to read` : null, q ? `${plural(q, 'email', 'emails')} to review` : null].filter(Boolean).join(' · ') || 'All caught up';
  const runActive = live?.active || starting;
  main.replaceChildren(...[
    pageHeader({
      pretitle: new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' }),
      title: 'Today',
      subtitle,
      actions: [
        el('button', { type: 'button', class: 'btn btn-ghost-secondary', onclick: addCompany }, icon('plus'), 'Add company'),
        q ? el('button', { type: 'button', class: 'btn', disabled: runActive, title: runActive ? 'A run is going on' : '', onclick: (e) => runNow(e.currentTarget) }, icon('play'), runActive ? 'Running…' : 'Run now') : null,
      ].filter(Boolean),
    }),
    ...alerts(h),
    repliesBlock(h),
    mainAction(h),
    el('div', { id: 'live' }),
    statusLine(h),
    tabs(h),
    inProgress(h),
  ].filter(Boolean));
  renderLive();
  main.setAttribute('aria-busy', 'false');
  revealOnce(main);
}

let loading = false;
async function load() {
  if (loading) return;
  loading = true;
  try {
    const next = await api('GET', '/api/home');
    const json = JSON.stringify({ ...next, worker: { alive: next.worker?.alive } });
    if (json === lastJson) return;
    lastJson = json;
    data = next;
    modeChips(chips, data);
    render(data);
  } catch (err) {
    lastJson = '';
    main.replaceChildren(el('div', { class: 'card' }, emptyState({ iconName: 'alert', title: 'Could not load Today', text: err.message,
      action: el('button', { type: 'button', class: 'btn', onclick: (e) => withBusy(e.currentTarget, 'Loading', load) }, icon('refresh'), 'Try again') })));
    main.setAttribute('aria-busy', 'false');
  } finally {
    loading = false;
  }
}

// Live run data: every 2 s while something runs, every 30 s otherwise. When a run ends, Today reloads.
let liveTimer = null;
let wasActive = false;
async function loadLive() {
  clearTimeout(liveTimer);
  try {
    live = await api('GET', '/api/run/live');
    live._at = Date.now();
    if (live.active) starting = false;
    else if (starting && live.job && ['done', 'failed'].includes(live.job.status) && Date.now() - new Date(live.job.finishedAt || 0).getTime() < 5000) starting = false;
    setRunPill(live);
    if (data) {
      renderLive();
      if (wasActive && !live.active) { lastJson = ''; load(); }
      else if (live.active && !wasActive) render(data);
    }
    wasActive = !!live.active;
  } catch { /* keep the last panel */ }
  liveTimer = setTimeout(() => { if (!document.hidden) loadLive(); else liveTimer = setTimeout(loadLive, 2000); }, live?.active || starting ? 2000 : 30_000);
}

skeletonPage();
// Both requests start at once; the run panel fills in as soon as its answer arrives.
const livePromise = loadLive();
load().then(() => livePromise.then(renderLive));
// While a run is going on, the lists refresh every 10 s so new emails appear; otherwise every 30 s.
setInterval(() => { if (!document.hidden && !document.querySelector('dialog[open]')) load(); }, 10_000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) { load(); loadLive(); } });
// The elapsed time ticks every second without redrawing the panel.
setInterval(() => {
  const t = document.getElementById('run-elapsed');
  if (t && live?.job?.status === 'running') t.textContent = elapsed(live.job.elapsedMs + (Date.now() - live._at));
}, 1000);
window.addEventListener('hashchange', () => { const k = location.hash.slice(1); if (['todo', 'sent', 'replies'].includes(k) && k !== tab) { tab = k; if (data) render(data); } });
