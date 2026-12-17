// Today: run status, what needs Kartik, then the pipeline board.
import { el, icon, api, header, modeChips, statusPill, toast, act, confirmDialog, formDialog, skeleton, emptyState, usd, inr, fmtTime, rel, withBusy } from './app.js?v=20261217b';

const chips = header('home');
const main = document.getElementById('main');
let data = null;

function skeletonPage() {
  main.replaceChildren(
    el('div', { class: 'page-head' }, el('div', {}, el('div', { class: 'skel line', style: 'width:220px;height:24px' }), el('div', { class: 'skel line', style: 'width:320px' }))),
    el('div', { class: 'grid cols-4' }, skeleton('block', 4)),
    el('div', { class: 'section-title' }, el('div', { class: 'skel line', style: 'width:140px' })),
    el('div', { class: 'card card-body' }, skeleton('line', 4)),
  );
}

function meter(value, max) {
  const pct = max > 0 ? Math.min(100, (value / max) * 100) : 0;
  return el('div', { class: `meter${pct >= 100 ? ' bad' : pct >= 80 ? ' warn' : ''}`, role: 'meter', 'aria-valuemin': 0, 'aria-valuemax': max, 'aria-valuenow': value.toFixed(3) },
    el('span', { style: `width:${pct.toFixed(1)}%` }));
}

function statTiles(h) {
  const r = h.run;
  const next = new Date(r.nextRunAt);
  const dueNow = next.getTime() <= Date.now() + 60_000;
  const runTile = el('div', { class: 'card stat' },
    el('div', { class: 'label' }, icon('calendar'), 'Next run'),
    el('div', { class: 'value', text: dueNow ? 'Due now' : `${next.toLocaleDateString('en-IN', { weekday: 'short' })} ${fmtTime(next)}` }),
    el('div', { class: 'hint', text: `Every day at ${r.scheduleTime}, up to ${r.dailyLimit} companies` }),
    el('div', { class: 'foot' }, h.worker.alive
      ? el('span', { class: 'pill tone-good' }, el('span', { class: 'dot good' }), 'Worker running')
      : el('span', { class: 'pill tone-warn', title: 'Scheduled runs only start while the worker is running (docker compose up -d worker)' }, icon('power'), 'Worker stopped')));

  const todayTile = el('div', { class: 'card stat' },
    el('div', { class: 'label' }, icon('search'), 'Today'),
    el('div', { class: 'value', text: r.researchedToday > r.dailyLimit ? `${r.researchedToday} researched` : `${r.researchedToday} of ${r.dailyLimit}` }),
    el('div', { class: 'hint', text: r.leftToday ? `${r.leftToday} compan${r.leftToday === 1 ? 'y' : 'ies'} left today` : `Daily limit of ${r.dailyLimit} reached` }),
    meter(r.researchedToday, r.dailyLimit),
    r.today?.status === 'failed' ? el('div', { class: 'hint', style: 'color:var(--bad)', text: `Today's run failed: ${r.today.error || 'see Activity'}` }) : null);

  const s = h.spend;
  const spendTile = el('div', { class: 'card stat' },
    el('div', { class: 'label' }, icon('wallet'), 'Spend'),
    el('div', { class: 'value' }, usd(s.todayUsd), el('span', { class: 'muted small', text: ` today of ${usd(s.dailyBudgetUsd)}` })),
    meter(s.todayUsd, s.dailyBudgetUsd),
    el('div', { class: 'hint', style: 'margin-top:6px', text: `${usd(s.monthUsd)} this month of ${usd(s.monthlyBudgetUsd)} (${inr(s.monthUsd, s.usdToInr)})` }),
    meter(s.monthUsd, s.monthlyBudgetUsd),
    h.key.mock ? el('div', { class: 'hint muted', text: 'Demo mode: costs are simulated' }) : null);

  const g = h.gmail;
  const daysLeft = g.testingExpiresAt ? Math.ceil((new Date(g.testingExpiresAt) - Date.now()) / 86400_000) : null;
  const gmailTile = el('div', { class: 'card stat' },
    el('div', { class: 'label' }, icon('mail'), 'Gmail and API key'),
    el('div', { class: 'value', style: 'font-size:17px' }, g.connected ? (g.email || 'Connected') : 'Not connected'),
    el('div', { class: 'hint', text: g.connected
      ? (h.mode === 'mock' ? 'Demo mailbox: drafts stay inside the app' : daysLeft != null ? `Reconnect in ${Math.max(0, daysLeft)} day${daysLeft === 1 ? '' : 's'} (Google testing mode)` : 'Drafts go to your Gmail')
      : 'Emails download as .eml until you connect' }),
    el('div', { class: 'foot row' },
      g.connected ? el('span', { class: 'pill tone-good' }, el('span', { class: 'dot good' }), 'Drafts on') : el('a', { class: 'btn small primary', href: '/settings#gmail' }, 'Connect Gmail'),
      h.key.mock ? el('span', { class: 'pill tone-warn', title: 'Add ANTHROPIC_API_KEY to .env to go live' }, icon('key'), 'No API key') : el('span', { class: 'pill tone-good' }, icon('key'), 'API key set')));

  return el('div', { class: 'grid cols-4' }, runTile, todayTile, spendTile, gmailTile);
}

const NEED_TONE = { reply: 'good', check: 'warn', review: 'accent', followup: 'accent', error: 'bad', website: 'warn' };
const NEED_ICON = { reply: 'reply', check: 'eye', review: 'mail', followup: 'reply', error: 'alert', website: 'globe' };

function needsList(h) {
  if (!h.needs.length) {
    return el('div', { class: 'card' }, emptyState({
      iconName: 'check', title: 'Nothing needs you right now',
      text: h.worker.alive ? `The next run starts ${rel(h.run.nextRunAt)}. New emails will show up here for review.` : 'Start the worker for daily runs, or run one company now from the board below.',
    }));
  }
  const reviewIds = h.needs.filter((n) => ['check', 'review', 'followup'].includes(n.kind)).map((n) => n.companyId);
  sessionStorage.setItem('reviewQueue', JSON.stringify(reviewIds));
  return el('div', { class: 'card' }, el('ul', { class: 'queue' }, h.needs.map((n) => {
    const actionEl = n.action.href
      ? el('a', { class: `btn small${['check', 'review', 'website'].includes(n.kind) ? ' primary' : ''}`, href: n.action.href }, n.action.label)
      : el('button', { class: 'small', type: 'button', onclick: (e) => retry(e.currentTarget, n) }, icon('refresh'), n.action.label);
    return el('li', {},
      el('span', { class: `ico tone-${NEED_TONE[n.kind]}` }, icon(NEED_ICON[n.kind])),
      el('div', { style: 'min-width:0' }, el('div', { class: 't' }, el('a', { href: `/company/${n.companyId}`, style: 'color:inherit', text: n.title })), el('div', { class: 'd', text: n.detail || '' })),
      actionEl);
  })));
}

async function retry(btn, n) {
  const out = await act(btn, 'Starting', () => api('POST', n.action.api), { ok: (r) => (r.via === 'worker' ? `${n.name} queued for the worker` : `Working on ${n.name} now`), fail: 'Could not retry' });
  if (out) setTimeout(load, 1500);
}

function board(h) {
  const cols = h.columns.map((c) => el('section', { class: 'col', 'aria-label': c.title },
    el('header', {}, el('span', { text: c.title }), el('span', { class: 'n', text: c.items.length })),
    c.items.length ? c.items.map((r) => el('a', { class: 'tile', href: `/company/${r.id}` },
      el('div', { class: 'name', text: r.name }),
      el('div', { class: 'sub', text: r.job_title || r.domain || 'No job post' }),
      statusPill(r.status))) : el('div', { class: 'empty', text: c.key === 'found' ? 'New companies appear here after discovery.' : 'Nothing here yet.' })));
  return el('div', { class: 'board', tabindex: 0, 'aria-label': 'Pipeline board' }, cols);
}

function closedList(h) {
  // No-contact companies already sit on the board (Contact found column); this list is for the ones out of play.
  const closed = h.closed.filter((r) => r.stage !== 'no_contact');
  if (!closed.length) return null;
  return el('details', { class: 'card card-body', style: 'margin-top:16px' },
    el('summary', { style: 'cursor:pointer;font-weight:600' }, `Skipped or do-not-contact (${closed.length})`),
    el('table', { class: 'simple', style: 'margin-top:8px' },
      el('tbody', {}, closed.map((r) => el('tr', {},
        el('td', {}, el('a', { href: `/company/${r.id}`, text: r.name })),
        el('td', { class: 'muted', text: r.domain || '' }),
        el('td', {}, statusPill(r.status)),
        el('td', {}, r.careers_url ? el('a', { href: r.careers_url, target: '_blank', rel: 'noopener noreferrer', text: 'Careers page' }) : null))))));
}

async function runNow(btn) {
  const h = data;
  const n = h.run.leftToday || h.run.dailyLimit;
  const est = (h.spend.avgPerCompanyUsd || 0.04) * n;
  const ok = await confirmDialog({
    title: `Run the pipeline for up to ${n} compan${n === 1 ? 'y' : 'ies'}?`,
    body: h.key.mock ? 'Demo mode: nothing real is called.' : `This uses the Claude API (about ${usd(est)}, ${inr(est, h.spend.usdToInr)}). Emails wait for your review; nothing is sent.`,
    confirm: 'Run now',
  });
  if (!ok) return;
  const out = await act(btn, 'Starting', () => api('POST', '/api/run', { type: 'pipeline', limit: n }), {
    ok: h.worker.alive ? 'Run queued. The worker picks it up in a few seconds.' : 'Run queued. It starts when the worker is running.',
    fail: 'Could not start the run',
  });
  if (out) setTimeout(load, 2000);
}

function addCompany() {
  formDialog({
    title: 'Add a company',
    intro: 'Use the company\'s own website, not a job board link.',
    submit: 'Add company',
    fields: [
      { name: 'name', label: 'Company name', required: true },
      { name: 'website', label: 'Website', placeholder: 'https://company.com', required: true },
      { name: 'jobUrl', label: 'Job post URL', type: 'url', help: 'Optional' },
      { name: 'jobTitle', label: 'Job title', help: 'Optional, e.g. Backend Developer' },
      { name: 'process', label: 'Research it and write the email now', type: 'checkbox', value: true },
    ],
    onSubmit: async (v) => {
      const r = await api('POST', '/api/companies', { name: v.name, website: v.website, jobUrl: v.jobUrl || undefined, jobTitle: v.jobTitle || undefined });
      if (v.process) await api('POST', `/api/companies/${r.id}/process`);
      toast(r.created ? `${v.name} added${v.process ? '. Research has started.' : ''}` : `${v.name} was already in the pipeline`);
      setTimeout(() => { location.href = `/company/${r.id}`; }, 600);
    },
  });
}

function render(h) {
  const n = h.needs.length;
  main.replaceChildren(...[
    el('div', { class: 'page-head' },
      el('div', {}, el('h1', { text: 'Today' }), el('p', { class: 'sub', text: n ? `${n} thing${n === 1 ? '' : 's'} need${n === 1 ? 's' : ''} you` : 'All caught up' })),
      el('div', { class: 'row' },
        el('button', { type: 'button', onclick: addCompany }, icon('plus'), 'Add company'),
        el('button', { type: 'button', class: 'primary', onclick: (e) => runNow(e.currentTarget) }, icon('play'), 'Run now'))),
    statTiles(h),
    el('div', { class: 'section-title' }, el('h2', {}, 'Needs you', el('span', { class: 'count', text: n ? `(${n})` : '' }))),
    needsList(h),
    el('div', { class: 'section-title' }, el('h2', { text: 'Pipeline' }), el('span', { class: 'small muted', text: 'Click a company to open it' })),
    board(h),
    closedList(h),
  ].filter(Boolean));
  main.setAttribute('aria-busy', 'false');
}

async function load() {
  try {
    data = await api('GET', '/api/home');
    modeChips(chips, data);
    render(data);
  } catch (err) {
    main.replaceChildren(el('div', { class: 'card' }, emptyState({ iconName: 'alert', title: 'Could not load today\'s queue', text: err.message,
      action: el('button', { type: 'button', onclick: (e) => withBusy(e.currentTarget, 'Loading', load) }, icon('refresh'), 'Try again') })));
  }
}

skeletonPage();
load();
// Keep the page fresh while work runs in the background.
setInterval(() => { if (!document.hidden && !document.querySelector('dialog[open]')) load(); }, 20_000);
