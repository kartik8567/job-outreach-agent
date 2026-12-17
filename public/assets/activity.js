// Activity: what the system did and spent, day by day.
import { el, icon, api, header, modeChips, skeleton, emptyState, usd, inr, fmtTime } from './app.js?v=20261217b';

const chips = header('activity');
const main = document.getElementById('main');
const STAGE_NAMES = { discover: 'discover', research: 'research', contact: 'contact', writer: 'writing', checker: 'fact check', followup: 'follow-ups' };

function dayLabel(d) {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
  const y = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(Date.now() - 86400_000));
  const nice = new Date(`${d}T12:00:00`).toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'short' });
  return d === today ? `Today, ${nice}` : d === y ? `Yesterday, ${nice}` : nice;
}

function dayCard(d, budget, rate) {
  const pct = budget > 0 ? Math.min(100, (d.usd / budget) * 100) : 0;
  const stages = Object.entries(d.byStage).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${STAGE_NAMES[k] || k} ${usd(v)}`).join(', ');
  return el('section', { class: 'card card-body day', 'aria-label': dayLabel(d.day) },
    el('div', { class: 'row', style: 'justify-content:space-between' }, el('h2', { text: dayLabel(d.day) }),
      el('span', { class: 'small muted', text: `${usd(d.usd)} (${inr(d.usd, rate)})` })),
    el('div', { class: `meter${pct >= 100 ? ' bad' : pct >= 80 ? ' warn' : ''}`, title: `${pct.toFixed(0)}% of the daily budget` }, el('span', { style: `width:${pct.toFixed(1)}%` })),
    el('div', { class: 'totals', style: 'margin-top:12px' },
      el('span', {}, el('b', { text: d.companies }), ' companies worked on'),
      el('span', {}, el('b', { text: d.calls }), ' model calls'),
      el('span', {}, el('b', { text: d.searches }), ' web searches'),
      el('span', {}, el('b', { text: d.fetches }), ' page fetches')),
    stages ? el('p', { class: 'small muted', style: 'margin-top:8px', text: `Spend by stage: ${stages}` }) : null,
    d.items.length ? el('ul', { class: 'events' }, d.items.map((e) => el('li', {},
      el('span', { class: 'when', text: fmtTime(e.at) }),
      el('span', {}, e.companyId ? el('a', { href: `/company/${e.companyId}`, text: e.company || `#${e.companyId}` }) : el('span', { class: 'muted', text: 'System' })),
      el('span', { class: e.tone === 'bad' ? 'bad' : '' }, e.tone === 'bad' ? icon('alert') : null, ' ', e.label, e.detail ? el('span', { class: 'muted', text: `: ${e.detail}` }) : null))))
      : el('p', { class: 'small muted', text: 'No events recorded.' }));
}

async function load() {
  main.replaceChildren(el('div', { class: 'card card-body' }, skeleton('line', 5)));
  try {
    const [a, h] = await Promise.all([api('GET', '/api/activity?days=14'), api('GET', '/api/home')]);
    modeChips(chips, h);
    const total = a.days.reduce((s, d) => s + d.usd, 0);
    main.replaceChildren(
      el('div', { class: 'page-head' }, el('div', {}, el('h1', { text: 'Activity' }),
        el('p', { class: 'sub', text: `Last 14 days: ${usd(total)} (${inr(total, a.usdToInr)})${a.mock ? ', simulated in demo mode' : ''}. Daily budget ${usd(h.spend.dailyBudgetUsd)}.` }))),
      ...(a.days.length ? a.days.map((d) => dayCard(d, h.spend.dailyBudgetUsd, a.usdToInr))
        : [el('div', { class: 'card' }, emptyState({ iconName: 'clock', title: 'Nothing has happened yet', text: 'Runs, drafts and spend show up here day by day. Start one from Today.', action: el('a', { class: 'btn primary', href: '/' }, 'Go to Today') }))]));
  } catch (err) {
    main.replaceChildren(el('div', { class: 'card' }, emptyState({ iconName: 'alert', title: 'Could not load activity', text: err.message })));
  }
  main.setAttribute('aria-busy', 'false');
}

load();
