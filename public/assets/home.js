// Today: run status, what needs Kartik, then the pipeline board.
import { el, icon, api, header, modeChips, statusPill, statusDot, badge, statusColor, trackPill, toast, act, confirmDialog, formDialog, skeleton, emptyState, pageHeader, usd, inr, fmtTime, rel, withBusy, meter, revealOnce, CATEGORIES, CATEGORY_ORDER } from './app.js?v=20261218j';

const chips = header('home');
const main = document.getElementById('main');
let data = null;
let lastJson = '';      // the last payload drawn; a background refresh with the same data redraws nothing
let showAllNeeds = false;
const NEEDS_SHOWN = 6;  // a short list first (Miller's law); the rest one click away

function skeletonPage() {
  main.replaceChildren(
    el('div', { class: 'page-header' }, el('div', { class: 'skel line', style: 'width:180px;height:26px' }), el('div', { class: 'skel line', style: 'width:260px' })),
    el('div', { class: 'row row-cards' }, skeleton('block', 4).map((s) => el('div', { class: 'col-sm-6 col-xl-3' }, s))),
    el('div', { class: 'section-head' }, el('div', { class: 'skel line', style: 'width:140px' })),
    el('div', { class: 'card card-body' }, el('div', { class: 'skel line w-80' }), el('div', { class: 'skel line w-60' }), el('div', { class: 'skel line w-80' }), el('div', { class: 'skel line w-40' })),
  );
}

const kpi = (iconName, label, ...body) => el('div', { class: 'col-sm-6 col-xl-3' }, el('div', { class: 'card kpi' }, el('div', { class: 'card-body' },
  el('div', { class: 'subheader d-flex align-items-center gap-1' }, icon(iconName, 'icon icon-sm'), label), ...body)));

function statTiles(h) {
  const r = h.run;
  const next = new Date(r.nextRunAt);
  const dueNow = next.getTime() <= Date.now() + 60_000;
  const runTile = kpi('calendar', 'Next run',
    el('div', { class: 'kpi-value', text: dueNow ? 'Due now' : `${next.toLocaleDateString('en-IN', { weekday: 'short' })} ${fmtTime(next)}` }),
    el('div', { class: 'text-secondary', text: `Every day at ${r.scheduleTime}, up to ${r.dailyLimit} companies` }),
    el('div', { class: 'kpi-foot' }, h.worker.alive
      ? statusDot('green', 'Worker running', { animated: true })
      : badge('yellow', 'Worker stopped', { iconName: 'power', title: 'Scheduled runs only start while the worker is running (docker compose up -d worker)' })));

  const todayTile = kpi('search', 'Today',
    el('div', { class: 'kpi-value', text: r.researchedToday > r.dailyLimit ? `${r.researchedToday} researched` : `${r.researchedToday} of ${r.dailyLimit}` }),
    el('div', { class: 'text-secondary', text: r.leftToday ? `${r.leftToday} compan${r.leftToday === 1 ? 'y' : 'ies'} left today` : `Daily limit of ${r.dailyLimit} reached` }),
    meter(r.researchedToday, r.dailyLimit, { title: `${r.researchedToday} of ${r.dailyLimit} companies researched today` }),
    r.today?.status === 'failed' ? el('div', { class: 'text-danger small mt-2', text: `Today's run failed: ${r.today.error || 'see Activity'}` }) : null);

  const s = h.spend;
  const spendTile = kpi('wallet', 'Spend',
    el('div', { class: 'kpi-value' }, usd(s.todayUsd), el('small', { text: ` today of ${usd(s.dailyBudgetUsd)}` })),
    meter(s.todayUsd, s.dailyBudgetUsd, { title: 'Today against the daily budget' }),
    el('div', { class: 'text-secondary small mt-2', text: `${usd(s.monthUsd)} this month of ${usd(s.monthlyBudgetUsd)} (${inr(s.monthUsd, s.usdToInr)})` }),
    meter(s.monthUsd, s.monthlyBudgetUsd, { title: 'This month against the monthly budget' }),
    h.key.mock ? el('div', { class: 'text-secondary small mt-1', text: 'Demo mode: costs are simulated' }) : null);

  const g = h.gmail;
  const daysLeft = g.testingExpiresAt ? Math.ceil((new Date(g.testingExpiresAt) - Date.now()) / 86400_000) : null;
  const who = g.connected ? (g.email || 'Connected') : 'Not connected';
  const gmailTile = kpi('mail', 'Gmail and API key',
    el('div', { class: 'kpi-value trunc', title: who, text: who }),
    el('div', { class: 'text-secondary', text: g.connected
      ? (h.mode === 'mock' ? 'Demo mailbox: drafts stay inside the app' : daysLeft != null ? `Reconnect in ${Math.max(0, daysLeft)} day${daysLeft === 1 ? '' : 's'} (Google testing mode)` : 'Drafts go to your Gmail')
      : 'Emails download as .eml until you connect' }),
    h.send ? el('div', { class: 'small mt-2' }, `${h.send.sentToday} of ${h.send.cap} sent today`, h.send.queued ? `, ${h.send.queued} queued` : '',
      el('span', { class: 'text-secondary', text: h.send.warmup && h.send.cap === h.send.warmupCap ? ` (warm-up week ${h.send.week})` : '' }),
      meter(h.send.sentToday, h.send.cap, { title: 'Emails sent today against the send limit' })) : null,
    el('div', { class: 'kpi-foot' },
      g.connected ? statusDot('green', 'Connected') : el('a', { class: 'btn btn-sm', href: '/settings#gmail' }, icon('mail'), 'Connect Gmail'),
      h.key.mock ? badge('yellow', 'No API key', { iconName: 'key', title: 'Add ANTHROPIC_API_KEY to .env to go live' }) : badge('green', 'API key set', { iconName: 'key' })));

  return el('div', { class: 'row row-deck row-cards kpis' }, runTile, todayTile, spendTile, gmailTile);
}

const NEED_STATUS = { reply: 'replied', check: 'check', review: 'ready', followup: 'followup', error: 'error', website: 'needs_website' };
const NEED_ICON = { reply: 'reply', check: 'eye', review: 'mail', followup: 'reply', error: 'alert', website: 'globe' };

function needsList(h) {
  if (!h.needs.length) {
    return el('div', { class: 'card' }, emptyState({
      iconName: 'circleCheck', title: 'Nothing needs you right now',
      text: h.worker.alive ? `The next run starts ${rel(h.run.nextRunAt)}. New emails will show up here for review.` : 'Start the worker for daily runs, or run one company now from the board below.',
    }));
  }
  const reviewIds = h.needs.filter((n) => ['check', 'review', 'followup'].includes(n.kind)).map((n) => n.companyId);
  sessionStorage.setItem('reviewQueue', JSON.stringify(reviewIds));
  const shown = showAllNeeds ? h.needs : h.needs.slice(0, NEEDS_SHOWN);
  const hidden = h.needs.length - shown.length;
  return el('div', { class: 'card' }, el('div', { class: 'list-group list-group-flush list-group-hoverable needs' }, shown.map((n) => {
    // Buttons stay quiet here: the page's one primary button is "Run now".
    const actionEl = n.action.href
      ? el('a', { class: 'btn btn-sm', href: n.action.href }, n.action.label)
      : el('button', { class: 'btn btn-sm', type: 'button', onclick: (e) => retry(e.currentTarget, n) }, icon('refresh'), n.action.label);
    return el('div', { class: 'list-group-item' },
      el('span', { class: `avatar avatar-sm bg-${statusColor(NEED_STATUS[n.kind])}-lt`, 'aria-hidden': 'true' }, icon(NEED_ICON[n.kind])),
      el('div', { class: 'min-w-0' },
        el('div', { class: 't trunc', title: n.title }, el('a', { href: `/company/${n.companyId}`, text: n.title })),
        el('div', { class: 'd trunc', title: n.detail || '', text: n.detail || '' })),
      actionEl);
  })),
  hidden > 0 || showAllNeeds && h.needs.length > NEEDS_SHOWN
    ? el('div', { class: 'card-footer text-center py-2' }, el('button', { type: 'button', class: 'btn btn-ghost-secondary btn-sm', 'aria-expanded': String(showAllNeeds),
      onclick: () => { showAllNeeds = !showAllNeeds; render(data); } }, showAllNeeds ? 'Show fewer' : `Show all ${h.needs.length}`))
    : null);
}

// Every email in one category, with the same counts as the Emails page tabs.
function emailStrip(h) {
  const counts = h.review?.counts;
  if (!counts) return null;
  return el('div', { class: 'card mb-3' }, el('div', { class: 'card-body py-2 d-flex flex-wrap align-items-center gap-2' },
    el('span', { class: 'fw-medium me-1', text: 'Emails' }),
    CATEGORY_ORDER.map((k) => el('a', { class: `badge bg-${CATEGORIES[k].color}-lt text-decoration-none`, href: `/emails#${k}`, 'data-cat': k }, `${CATEGORIES[k].label} ${counts[k] || 0}`))));
}

async function retry(btn, n) {
  const out = await act(btn, 'Starting', () => api('POST', n.action.api), { ok: (r) => (r.via === 'worker' ? `${n.name} queued for the worker` : `Working on ${n.name} now`), fail: 'Could not retry' });
  if (out) setTimeout(load, 1500);
}

// Column top-edge colour follows the stage colours.
const COL_COLOR = { found: 'yellow', researched: 'secondary', contact: 'secondary', ready: 'blue', drafted: 'purple', sent: 'green', done: 'teal' };

function board(h) {
  const cols = h.columns.map((c) => el('section', { class: `card board-col col-${c.key}`, 'aria-label': `${c.title}, ${c.items.length}` },
    el('div', { class: `card-status-top bg-${COL_COLOR[c.key] || 'secondary'}` }),
    el('div', { class: 'card-header' }, el('h3', { class: 'card-title', text: c.title }), el('span', { class: 'badge bg-secondary-lt ms-auto', text: c.items.length })),
    el('div', { class: 'items', 'data-col': c.key },
      c.items.length ? c.items.map((r) => el('a', { class: 'card card-sm card-link card-link-pop tile', href: `/company/${r.id}`, title: [r.name, r.job_title || r.domain].filter(Boolean).join(' - ') },
        el('div', { class: 'card-body' },
          el('div', { class: 'name trunc', text: r.name }),
          el('div', { class: 'sub trunc', text: r.track === 'funded' ? [r.funding_round && `Raised: ${r.funding_round}`, r.domain].filter(Boolean).join(' · ') : r.job_title || r.domain || 'No job post' }),
          el('div', { class: 'badges' }, statusPill(r.status), trackPill(r.track))))) : el('div', { class: 'empty-col', text: c.key === 'found' ? 'New companies appear here after discovery.' : 'Nothing here yet.' }))));
  return el('div', { class: 'board', tabindex: 0, 'aria-label': 'Pipeline board' }, cols);
}

function closedList(h) {
  // No-contact companies already sit on the board (Contact found column); this list is for the ones out of play.
  const closed = h.closed.filter((r) => r.stage !== 'no_contact');
  if (!closed.length) return null;
  return el('details', { class: 'card mt-3' },
    el('summary', { class: 'card-header', style: 'cursor:pointer' }, el('h3', { class: 'card-title', text: `Skipped or do-not-contact (${closed.length})` })),
    el('div', { class: 'table-responsive' }, el('table', { class: 'table table-vcenter card-table' },
      el('tbody', {}, closed.map((r) => el('tr', {},
        el('td', { class: 'wrap-any' }, el('a', { href: `/company/${r.id}`, text: r.name })),
        el('td', { class: 'text-secondary wrap-any', text: r.domain || '' }),
        el('td', {}, statusPill(r.status)),
        el('td', { class: 'text-end' }, r.careers_url ? el('a', { href: r.careers_url, target: '_blank', rel: 'noopener noreferrer', text: 'Careers page' }) : null)))))));
}

async function runNow(btn) {
  const h = data;
  const n = h.run.leftToday || h.run.dailyLimit;
  const est = (h.spend.avgPerCompanyUsd || 0.04) * n;
  const ok = await confirmDialog({
    title: `Run the pipeline for up to ${n} compan${n === 1 ? 'y' : 'ies'}?`,
    body: h.key.mock ? 'Demo mode: nothing real is called.' : `This uses the Claude API (about ${usd(est)}, ${inr(est, h.spend.usdToInr)}). Emails wait for your review; nothing is sent until you press Send.`,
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
  // Keep the reader's place: board and column scroll positions survive a refresh.
  const oldBoard = main.querySelector('.board');
  const keep = oldBoard ? { x: oldBoard.scrollLeft, cols: Object.fromEntries([...oldBoard.querySelectorAll('.items')].map((c) => [c.dataset.col, c.scrollTop])) } : null;
  const n = h.needs.length;
  main.replaceChildren(...[
    pageHeader({
      pretitle: new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' }),
      title: 'Today',
      subtitle: n ? `${n} thing${n === 1 ? '' : 's'} need${n === 1 ? 's' : ''} you` : 'All caught up',
      actions: [
        el('button', { type: 'button', class: 'btn', onclick: addCompany }, icon('plus'), 'Add company'),
        el('button', { type: 'button', class: h.review?.queue ? 'btn' : 'btn btn-primary', onclick: (e) => runNow(e.currentTarget) }, icon('play'), 'Run now'),
        h.review?.queue ? el('a', { class: 'btn btn-primary', href: '/review' }, icon('eye'), `Review queue (${h.review.queue})`) : null].filter(Boolean),
    }),
    h.send?.paused ? el('div', { class: 'alert alert-danger', role: 'alert' }, icon('alert', 'icon alert-icon'),
      el('h4', { class: 'alert-heading', text: 'Sending is paused' }),
      el('div', { class: 'alert-description', text: `${h.send.paused.reason || 'A bounce was detected'}. Nothing is sent until you resume it in Settings.` }),
      el('div', { class: 'btn-list' }, el('a', { class: 'btn btn-sm', href: '/settings#sending' }, 'Open Settings'))) : null,
    statTiles(h),
    emailStrip(h),
    el('div', { class: 'section-head' }, el('h2', { class: 'h3 d-flex align-items-center gap-2' }, 'Needs you', n ? el('span', { class: 'badge bg-primary-lt', text: `${n}` }) : null)),
    needsList(h),
    el('div', { class: 'section-head' }, el('h2', { class: 'h3', text: 'Pipeline' }), el('span', { class: 'small text-secondary', text: 'Click a company to open it' })),
    board(h),
    closedList(h),
  ].filter(Boolean));
  if (keep) {
    const b = main.querySelector('.board');
    b.scrollLeft = keep.x;
    for (const c of b.querySelectorAll('.items')) c.scrollTop = keep.cols[c.dataset.col] || 0;
  }
  main.setAttribute('aria-busy', 'false');
  revealOnce(main);
}

let loading = false;
async function load() {
  if (loading) return;
  loading = true;
  try {
    const next = await api('GET', '/api/home');
    // The worker heartbeat time changes every few seconds; only whether it is alive matters for the page.
    const json = JSON.stringify({ ...next, worker: { alive: next.worker?.alive } });
    if (json === lastJson) return; // nothing changed: no DOM work at all
    lastJson = json;
    data = next;
    modeChips(chips, data);
    render(data);
  } catch (err) {
    lastJson = '';
    main.replaceChildren(el('div', { class: 'card' }, emptyState({ iconName: 'alert', title: 'Could not load today\'s queue', text: err.message,
      action: el('button', { type: 'button', class: 'btn', onclick: (e) => withBusy(e.currentTarget, 'Loading', load) }, icon('refresh'), 'Try again') })));
    main.setAttribute('aria-busy', 'false');
  } finally {
    loading = false;
  }
}

skeletonPage();
load();
// Keep the page fresh while work runs in the background: only while the tab is visible and no dialog is open.
let lastLoad = Date.now();
const tick = () => { if (!document.hidden && !document.querySelector('dialog[open]')) { lastLoad = Date.now(); load(); } };
setInterval(tick, 20_000);
document.addEventListener('visibilitychange', () => { if (!document.hidden && Date.now() - lastLoad > 20_000) tick(); });
