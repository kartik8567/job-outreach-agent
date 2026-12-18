// Emails: every email in one of six tabs, with counts. Status updates live while something is queued or sending.
// There is no "send all": each send is its own click (here, on the review screen or the company page).
import { el, icon, api, header, modeChips, skeleton, emptyState, pageHeader, badge, fmtDate, fmtTime, act, toast } from './app.js?v=20261218i';

const chips = header('emails');
const main = document.getElementById('main');
const TABS = ['review', 'ready', 'queued', 'sent', 'fix', 'skipped'];
const EMPTY = {
  review: 'Nothing waiting for you. New emails show up here after a run.',
  ready: 'Emails you marked "Save & next" wait here until you press Send.',
  queued: 'Nothing queued. A Send pressed within 4 minutes of the last one waits here for its slot.',
  sent: 'No email sent yet.',
  fix: 'Nothing needs fixing.',
  skipped: 'No skipped emails.',
};
let tab = TABS.includes(location.hash.slice(1)) ? location.hash.slice(1) : 'review';
let data = null;
let timer = null;

function chip(r) {
  if (r.tab === 'sent') {
    if (r.send_state === 'bounced') return badge('red', 'Bounced', { iconName: 'alert' });
    return r.replied ? badge('teal', 'Replied', { iconName: 'reply' }) : badge('green', 'Sent', { iconName: 'check' });
  }
  if (r.tab === 'queued') return r.send_state === 'sending' ? badge('blue', 'Sending now', { iconName: 'send' }) : badge('yellow', `Queued, ${fmtTime(r.scheduled_at)}`, { iconName: 'clock' });
  if (r.tab === 'fix') return badge(r.code === 'failed' ? 'red' : 'yellow', r.code === 'failed' ? 'Send failed' : r.code === 'rules' ? 'Old style' : 'Needs fix', { iconName: 'alert', title: r.reason || '' });
  if (r.tab === 'skipped') return badge('secondary', 'Skipped', { iconName: 'skip', title: r.reason || '' });
  if (r.tab === 'ready') return badge('blue', 'Ready', { iconName: 'check' });
  return badge('purple', 'To review', { iconName: 'eye' });
}

function when(r) {
  if (r.tab === 'sent') return fmtDate(r.sent_at);
  if (r.tab === 'queued') return r.scheduled_at ? `sends ${fmtTime(r.scheduled_at)}` : '';
  return fmtDate(r.updated_at);
}

function row(r) {
  const link = r.tab === 'review' || r.tab === 'fix' ? `/review#${r.id}` : `/company/${r.company_id}`;
  return el('tr', {},
    el('td', {}, el('a', { href: link, class: 'fw-medium', text: r.company }), r.kind === 'followup' ? el('span', { class: 'text-secondary small', text: ' (follow-up)' }) : null,
      r.stale_gmail_draft ? el('div', { class: 'small text-warning', text: 'Old Gmail draft is out of date' }) : null),
    el('td', { class: 'text-secondary trunc', text: r.to_email || 'no contact' }),
    el('td', { class: 'trunc', title: r.subject || '', text: r.subject || '' }),
    el('td', {}, chip(r), r.tab === 'fix' && r.reason ? el('div', { class: 'small text-secondary mt-1', text: r.reason }) : null,
      r.tab === 'skipped' && r.reason ? el('div', { class: 'small text-secondary mt-1', text: r.reason }) : null),
    el('td', { class: 'text-secondary small text-nowrap', text: when(r) }),
    el('td', { class: 'text-end' }, r.code === 'failed'
      ? el('button', { type: 'button', class: 'btn btn-sm', onclick: (e) => retry(e.currentTarget, r) }, icon('refresh'), 'Retry')
      : null));
}

async function retry(btn, r) {
  const out = await act(btn, 'Sending', () => api('POST', `/api/emails/${r.id}/send`), { ok: (o) => (o.queued ? `Queued, sends at ${fmtTime(o.at)}` : `Sent to ${r.to_email}`) });
  if (out) load();
}

function render() {
  const s = data.send;
  const tabs = el('ul', { class: 'nav nav-tabs card-header-tabs', role: 'tablist' }, TABS.map((k) => el('li', { class: 'nav-item' },
    el('a', { class: `nav-link${k === tab ? ' active' : ''}`, href: `#${k}`, role: 'tab', 'aria-selected': String(k === tab),
      onclick: (e) => { e.preventDefault(); tab = k; history.replaceState(null, '', `#${k}`); load(); } },
    data.labels[k], el('span', { class: `badge ms-2 ${k === tab ? 'bg-primary text-white' : 'bg-secondary-lt'}`, text: String(data.counts[k] || 0) })))));
  const rows = data.rows;
  const table = rows.length
    ? el('div', { class: 'table-responsive' }, el('table', { class: 'table card-table table-vcenter' },
      el('thead', {}, el('tr', {}, ['Company', 'Recipient', 'Subject', 'Status', tab === 'sent' ? 'Sent' : tab === 'queued' ? 'Send time' : 'Updated', ''].map((h) => el('th', { text: h })))),
      el('tbody', {}, rows.map(row))))
    : emptyState({ iconName: 'inbox', title: 'Nothing here', text: EMPTY[tab] });
  main.replaceChildren(
    pageHeader({ pretitle: 'All emails', title: 'Emails',
      subtitle: `${s.sentToday} of ${s.cap} sent today${s.queued ? `, ${s.queued} queued` : ''}. ${s.left} send${s.left === 1 ? '' : 's'} left today.${s.paused ? ' Sending is paused after a bounce.' : ''}`,
      actions: data.counts.review + data.counts.fix ? [el('a', { class: 'btn btn-primary', href: '/review' }, icon('eye'), `Open review queue (${data.counts.review + data.counts.fix})`)] : null }),
    el('div', { class: 'card' }, el('div', { class: 'card-header' }, tabs), table));
}

async function load() {
  try {
    const [d, h] = await Promise.all([api('GET', `/api/emails?tab=${tab}`), data ? null : api('GET', '/api/home')]);
    if (h) modeChips(chips, h);
    data = d;
    render();
    // Live: refresh while something is queued or sending.
    clearTimeout(timer);
    if (d.counts.queued) timer = setTimeout(load, 5000);
  } catch (err) {
    if (!data) main.replaceChildren(el('div', { class: 'card' }, emptyState({ iconName: 'alert', title: 'Could not load emails', text: err.message })));
    else toast(`Could not refresh: ${err.message}`, { tone: 'bad' });
  }
  main.setAttribute('aria-busy', 'false');
}

main.replaceChildren(el('div', { class: 'card card-body' }, skeleton('line', 6)));
window.addEventListener('hashchange', () => { const k = location.hash.slice(1); if (TABS.includes(k) && k !== tab) { tab = k; load(); } });
load();
