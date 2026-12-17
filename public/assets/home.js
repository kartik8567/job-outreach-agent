// Today: run status, what needs Kartik, then the pipeline board.
import { el, icon, api, header, modeChips, statusPill, toast, act, confirmDialog, formDialog, skeleton, emptyState, usd, inr, fmtTime, rel, withBusy, meter, revealOnce } from './app.js?v=20261218b';

const chips = header('home');
const main = document.getElementById('main');
let data = null;
let lastJson = '';      // the last payload drawn; a background refresh with the same data redraws nothing
let showAllNeeds = false;
const NEEDS_SHOWN = 6;  // a short list first (Miller's law); the rest one click away

function skeletonPage() {
  main.replaceChildren(
    el('div', { class: 'page-head' }, el('div', {}, el('div', { class: 'skel line', style: 'width:180px;height:26px' }), el('div', { class: 'skel line', style: 'width:260px' }))),
    el('div', { class: 'grid cols-4' }, skeleton('block', 4)),
    el('div', { class: 'section-title' }, el('div', { class: 'skel line', style: 'width:140px' })),
    el('div', { class: 'card card-body' }, el('div', { class: 'skel line w-80' }), el('div', { class: 'skel line w-60' }), el('div', { class: 'skel line w-80' }), el('div', { class: 'skel line w-40' })),
  );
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
    meter(r.researchedToday, r.dailyLimit, { title: `${r.researchedToday} of ${r.dailyLimit} companies researched today` }),
    r.today?.status === 'failed' ? el('div', { class: 'hint', style: 'color:var(--bad)', text: `Today's run failed: ${r.today.error || 'see Activity'}` }) : null);

  const s = h.spend;
  const spendTile = el('div', { class: 'card stat' },
    el('div', { class: 'label' }, icon('wallet'), 'Spend'),
    el('div', { class: 'value' }, usd(s.todayUsd), el('span', { class: 'muted small', text: ` today of ${usd(s.dailyBudgetUsd)}` })),
    meter(s.todayUsd, s.dailyBudgetUsd, { title: 'Today against the daily budget' }),
    el('div', { class: 'hint', style: 'margin-top:8px', text: `${usd(s.monthUsd)} this month of ${usd(s.monthlyBudgetUsd)} (${inr(s.monthUsd, s.usdToInr)})` }),
    meter(s.monthUsd, s.monthlyBudgetUsd, { title: 'This month against the monthly budget' }),
    h.key.mock ? el('div', { class: 'hint muted', style: 'margin-top:4px', text: 'Demo mode: costs are simulated' }) : null);

  const g = h.gmail;
  const daysLeft = g.testingExpiresAt ? Math.ceil((new Date(g.testingExpiresAt) - Date.now()) / 86400_000) : null;
  const who = g.connected ? (g.email || 'Connected') : 'Not connected';
  const gmailTile = el('div', { class: 'card stat' },
    el('div', { class: 'label' }, icon('mail'), 'Gmail and API key'),
    el('div', { class: 'value trunc', style: 'font-size:17px', title: who, text: who }),
    el('div', { class: 'hint', text: g.connected
      ? (h.mode === 'mock' ? 'Demo mailbox: drafts stay inside the app' : daysLeft != null ? `Reconnect in ${Math.max(0, daysLeft)} day${daysLeft === 1 ? '' : 's'} (Google testing mode)` : 'Drafts go to your Gmail')
      : 'Emails download as .eml until you connect' }),
    el('div', { class: 'foot row' },
      g.connected ? el('span', { class: 'pill tone-good' }, el('span', { class: 'dot good' }), 'Drafts on') : el('a', { class: 'btn small', href: '/settings#gmail' }, icon('mail'), 'Connect Gmail'),
      h.key.mock ? el('span', { class: 'pill tone-warn', title: 'Add ANTHROPIC_API_KEY to .env to go live' }, icon('key'), 'No API key') : el('span', { class: 'pill tone-good' }, icon('key'), 'API key set')));

  return el('div', { class: 'grid cols-4' }, runTile, todayTile, spendTile, gmailTile);
}

const NEED_TONE = { reply: 'st-replied', check: 'st-check', review: 'st-ready', followup: 'st-followup', error: 'st-error', website: 'st-needs_website' };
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
  const shown = showAllNeeds ? h.needs : h.needs.slice(0, NEEDS_SHOWN);
  const hidden = h.needs.length - shown.length;
  return el('div', { class: 'card' }, el('ul', { class: 'queue' }, shown.map((n) => {
    // Buttons stay quiet here: the page's one primary button is "Run now".
    const actionEl = n.action.href
      ? el('a', { class: 'btn small', href: n.action.href }, n.action.label)
      : el('button', { class: 'small', type: 'button', onclick: (e) => retry(e.currentTarget, n) }, icon('refresh'), n.action.label);
    return el('li', {},
      el('span', { class: `ico ${NEED_TONE[n.kind]}` }, icon(NEED_ICON[n.kind])),
      el('div', { style: 'min-width:0' },
        el('div', { class: 't', title: n.title }, el('a', { href: `/company/${n.companyId}`, text: n.title })),
        el('div', { class: 'd', title: n.detail || '', text: n.detail || '' })),
      actionEl);
  })),
  hidden > 0 || showAllNeeds && h.needs.length > NEEDS_SHOWN
    ? el('div', { class: 'queue-more' }, el('button', { type: 'button', class: 'ghost small', 'aria-expanded': String(showAllNeeds),
      onclick: () => { showAllNeeds = !showAllNeeds; render(data); } }, showAllNeeds ? 'Show fewer' : `Show all ${h.needs.length}`))
    : null);
}

async function retry(btn, n) {
  const out = await act(btn, 'Starting', () => api('POST', n.action.api), { ok: (r) => (r.via === 'worker' ? `${n.name} queued for the worker` : `Working on ${n.name} now`), fail: 'Could not retry' });
  if (out) setTimeout(load, 1500);
}

// Which list a company came from: a job post, or a recent funding round (no job post).
function trackPill(track) {
  return track === 'funded'
    ? el('span', { class: 'pill tone-accent', title: 'Recently funded startup. The email congratulates them on the round; it does not mention a job post.' }, 'Funded')
    : el('span', { class: 'pill tone-neutral', title: 'Found through a job post' }, 'Job');
}

function board(h) {
  const cols = h.columns.map((c) => el('section', { class: `col col-${c.key}`, 'aria-label': `${c.title}, ${c.items.length}` },
    el('header', {}, el('span', { text: c.title }), el('span', { class: 'n', text: c.items.length })),
    el('div', { class: 'items', 'data-col': c.key },
      c.items.length ? c.items.map((r) => el('a', { class: 'tile', href: `/company/${r.id}`, title: [r.name, r.job_title || r.domain].filter(Boolean).join(' - ') },
        el('div', { class: 'name', text: r.name }),
        el('div', { class: 'sub', text: r.track === 'funded' ? [r.funding_round && `Raised: ${r.funding_round}`, r.domain].filter(Boolean).join(' · ') : r.job_title || r.domain || 'No job post' }),
        el('div', { class: 'row', style: 'gap:6px' }, statusPill(r.status), trackPill(r.track)))) : el('div', { class: 'empty', text: c.key === 'found' ? 'New companies appear here after discovery.' : 'Nothing here yet.' }))));
  return el('div', { class: 'board', tabindex: 0, 'aria-label': 'Pipeline board' }, cols);
}

function closedList(h) {
  // No-contact companies already sit on the board (Contact found column); this list is for the ones out of play.
  const closed = h.closed.filter((r) => r.stage !== 'no_contact');
  if (!closed.length) return null;
  return el('details', { class: 'card card-body', style: 'margin-top:16px' },
    el('summary', { style: 'cursor:pointer;font-weight:600' }, `Skipped or do-not-contact (${closed.length})`),
    el('div', { class: 'table-wrap', style: 'margin-top:8px' }, el('table', { class: 'simple' },
      el('tbody', {}, closed.map((r) => el('tr', {},
        el('td', {}, el('a', { href: `/company/${r.id}`, text: r.name })),
        el('td', { class: 'muted', text: r.domain || '' }),
        el('td', {}, statusPill(r.status)),
        el('td', {}, r.careers_url ? el('a', { href: r.careers_url, target: '_blank', rel: 'noopener noreferrer', text: 'Careers page' }) : null)))))));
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
  // Keep the reader's place: board and column scroll positions survive a refresh.
  const oldBoard = main.querySelector('.board');
  const keep = oldBoard ? { x: oldBoard.scrollLeft, cols: Object.fromEntries([...oldBoard.querySelectorAll('.items')].map((c) => [c.dataset.col, c.scrollTop])) } : null;
  const n = h.needs.length;
  main.replaceChildren(...[
    el('div', { class: 'page-head' },
      el('div', {}, el('h1', { text: 'Today' }), el('p', { class: 'sub', text: n ? `${n} thing${n === 1 ? '' : 's'} need${n === 1 ? 's' : ''} you` : 'All caught up' })),
      el('div', { class: 'row' },
        el('button', { type: 'button', onclick: addCompany }, icon('plus'), 'Add company'),
        el('button', { type: 'button', class: 'primary', onclick: (e) => runNow(e.currentTarget) }, icon('play'), 'Run now'))),
    statTiles(h),
    el('div', { class: 'section-title' }, el('h2', {}, 'Needs you', el('span', { class: 'count', text: n ? `${n}` : '' }))),
    needsList(h),
    el('div', { class: 'section-title' }, el('h2', { text: 'Pipeline' }), el('span', { class: 'small muted', text: 'Click a company to open it' })),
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
      action: el('button', { type: 'button', onclick: (e) => withBusy(e.currentTarget, 'Loading', load) }, icon('refresh'), 'Try again') })));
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
