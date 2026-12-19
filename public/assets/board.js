// The full pipeline board: every company by stage. Today links here ("Full board"); it is not on Today itself.
import { el, api, header, modeChips, statusPill, trackPill, emptyState, pageHeader, icon, withBusy } from './app.js?v=20261219c';

const chips = header('board');
const main = document.getElementById('main');

const COL_COLOR = { found: 'secondary', researched: 'secondary', contact: 'secondary', ready: 'blue', drafted: 'purple', sent: 'green', done: 'teal' };

function board(h) {
  const cols = h.columns.map((c) => el('section', { class: `card board-col col-${c.key}`, 'aria-label': `${c.title}, ${c.items.length}` },
    el('div', { class: `card-status-top bg-${COL_COLOR[c.key] || 'secondary'}` }),
    el('div', { class: 'card-header' }, el('h3', { class: 'card-title', text: c.title }), el('span', { class: 'badge bg-secondary-lt ms-auto', text: c.items.length })),
    el('div', { class: 'items', 'data-col': c.key },
      c.items.length ? c.items.map((r) => el('a', { class: 'card card-sm card-link card-link-pop tile', href: `/company/${r.id}`, title: [r.name, r.job_title || r.domain].filter(Boolean).join(' - ') },
        el('div', { class: 'card-body' },
          el('div', { class: 'name trunc', text: r.name }),
          el('div', { class: 'sub trunc', text: r.track === 'funded' ? [r.funding_round && `Raised: ${r.funding_round}`, r.domain].filter(Boolean).join(' · ') : r.job_title || r.domain || 'No job post' }),
          el('div', { class: 'badges' }, statusPill(r.status), trackPill(r.track))))) : el('div', { class: 'empty-col', text: 'Nothing here.' }))));
  return el('div', { class: 'board', tabindex: 0, 'aria-label': 'Pipeline board' }, cols);
}

function notFit(h) {
  const closed = h.closed.filter((r) => r.stage !== 'no_contact');
  if (!closed.length) return null;
  return el('details', { class: 'card mt-3' },
    el('summary', { class: 'card-header', style: 'cursor:pointer' }, el('h3', { class: 'card-title', text: `Not a fit (${closed.length})` })),
    el('div', { class: 'table-responsive' }, el('table', { class: 'table table-vcenter card-table' },
      el('tbody', {}, closed.map((r) => el('tr', {},
        el('td', { class: 'wrap-any' }, el('a', { href: `/company/${r.id}`, text: r.name })),
        el('td', {}, statusPill(r.status)),
        el('td', { class: 'text-secondary wrap-any small', text: r.status.detail || '' })))))));
}

async function load() {
  try {
    const h = await api('GET', '/api/home');
    modeChips(chips, h);
    main.replaceChildren(
      pageHeader({ title: 'Full board', subtitle: 'Every company by where it is. Click one to open it.', actions: [el('a', { class: 'btn', href: '/' }, 'Back to Today')] }),
      board(h), notFit(h));
  } catch (err) {
    main.replaceChildren(el('div', { class: 'card' }, emptyState({ iconName: 'alert', title: 'Could not load the board', text: err.message,
      action: el('button', { type: 'button', class: 'btn', onclick: (e) => withBusy(e.currentTarget, 'Loading', load) }, icon('refresh'), 'Try again') })));
  }
  main.setAttribute('aria-busy', 'false');
}
load();
