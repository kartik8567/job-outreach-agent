// Activity: what the system did and spent, day by day.
import { el, icon, api, header, modeChips, skeleton, emptyState, pageHeader, usd, inr, fmtTime, meter, revealOnce } from './app.js?v=20261219c';

const chips = header('activity');
const main = document.getElementById('main');
const STAGE_NAMES = { discover: 'discover', research: 'research', contact: 'contact', writer: 'writing', checker: 'fact check', followup: 'follow-ups', reply: 'answers to replies', icp: 'fit check', website: 'website search', autofix: 'rewrites' };

function dayLabel(d) {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
  const y = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(Date.now() - 86400_000));
  const nice = new Date(`${d}T12:00:00`).toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'short' });
  return d === today ? `Today, ${nice}` : d === y ? `Yesterday, ${nice}` : nice;
}

const stat = (label, value) => el('div', { class: 'datagrid-item' }, el('div', { class: 'datagrid-title', text: label }), el('div', { class: 'datagrid-content h3 mb-0', text: value }));

function dayCard(d, budget, rate) {
  const pct = budget > 0 ? Math.min(100, (d.usd / budget) * 100) : 0;
  const stages = Object.entries(d.byStage).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${STAGE_NAMES[k] || k} ${usd(v)}`).join(', ');
  return el('section', { class: 'card mb-3', 'aria-label': dayLabel(d.day) },
    el('div', { class: 'card-header' }, el('h2', { class: 'card-title', text: dayLabel(d.day) }),
      el('div', { class: 'card-actions' }, el('span', { class: 'badge bg-secondary-lt', text: `${usd(d.usd)} (${inr(d.usd, rate)})` }))),
    el('div', { class: 'card-body' },
      el('div', { class: 'd-flex justify-content-between small text-secondary' }, el('span', { text: 'Daily budget used' }), el('span', { text: `${pct.toFixed(0)}%` })),
      meter(d.usd, budget, { title: `${pct.toFixed(0)}% of the daily budget` }),
      el('div', { class: 'datagrid mt-3' },
        stat('Companies worked on', d.companies), stat('Model calls', d.calls), stat('Web searches', d.searches), stat('Page fetches', d.fetches)),
      stages ? el('p', { class: 'small text-secondary mt-3 mb-0', text: `Spend by stage: ${stages}` }) : null),
    d.items.length ? el('div', { class: 'table-responsive' }, el('table', { class: 'table card-table events' }, el('tbody', {}, d.items.map((e) => el('tr', {},
      el('td', { class: 'when', text: fmtTime(e.at) }),
      el('td', { class: 'who' }, e.companyId ? el('a', { href: `/company/${e.companyId}`, title: e.company || '', text: e.company || `#${e.companyId}` }) : el('span', { class: 'text-secondary', text: 'System' })),
      el('td', { class: e.tone === 'bad' ? 'text-danger' : '' }, e.tone === 'bad' ? icon('alert') : null, ' ', e.label, e.detail ? el('span', { class: 'text-secondary', text: `: ${e.detail}` }) : null))))))
      : el('div', { class: 'card-footer small text-secondary', text: 'No events recorded.' }));
}

async function load() {
  main.replaceChildren(el('div', { class: 'skel line', style: 'width:160px;height:26px' }), el('div', { class: 'skel line', style: 'width:340px;margin-bottom:24px' }), el('div', { class: 'card card-body' }, skeleton('line', 5)));
  try {
    const [a, h] = await Promise.all([api('GET', '/api/activity?days=14'), api('GET', '/api/home')]);
    modeChips(chips, h);
    const total = a.days.reduce((s, d) => s + d.usd, 0);
    main.replaceChildren(
      pageHeader({ pretitle: 'Last 14 days', title: 'Activity',
        subtitle: `${usd(total)} (${inr(total, a.usdToInr)})${a.mock ? ', simulated in demo mode' : ''}. Daily budget ${usd(h.spend.dailyBudgetUsd)}.` }),
      ...(a.days.length ? a.days.map((d) => dayCard(d, h.spend.dailyBudgetUsd, a.usdToInr))
        : [el('div', { class: 'card' }, emptyState({ iconName: 'history', title: 'Nothing has happened yet', text: 'Runs, drafts and spend show up here day by day. Start one from Today.', action: el('a', { class: 'btn btn-primary', href: '/' }, 'Go to Today') }))]));
    revealOnce(main);
  } catch (err) {
    main.replaceChildren(el('div', { class: 'card' }, emptyState({ iconName: 'alert', title: 'Could not load activity', text: err.message })));
  }
  main.setAttribute('aria-busy', 'false');
}

load();
