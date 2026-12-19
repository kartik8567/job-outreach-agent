// Settings: Gmail, schedule and limits, targets, models and budget, resume, do-not-contact list.
import { el, icon, api, header, modeChips, toast, act, confirmDialog, withBusy, skeleton, emptyState, pageHeader, badge, statusDot, usd, inr, fmtDate, meter, revealOnce } from './app.js?v=20261219c';

const chips = header('settings');
const main = document.getElementById('main');
let D = null;
let H = null;
let oauthError = null; // reason code from a failed Gmail connect (?gmail=error&reason=...)

// What went wrong connecting Gmail, in plain English, and what to do next. The technical detail is in the server log.
const OAUTH_ERRORS = {
  api_disabled: { text: 'Gmail couldn\'t connect: the Gmail API is turned off in your Google Cloud project. Turn it on, wait a minute, then connect again.', link: ['Turn on the Gmail API', 'https://console.cloud.google.com/apis/library/gmail.googleapis.com'] },
  denied: { text: 'Gmail wasn\'t connected because access was not allowed on the Google screen. Connect again and allow both Gmail permissions.' },
  cancelled: { text: 'The Google sign-in was cancelled before it finished. Connect again to try once more.' },
  expired: { text: 'The Google sign-in took too long or was opened twice, so it expired. Connect again and finish it in one go.' },
  no_refresh: { text: 'Google did not give the app a lasting sign-in. Remove the app from your Google account permissions, then connect again.', link: ['Open Google account permissions', 'https://myaccount.google.com/permissions'] },
  scopes: { text: 'Not every Gmail permission was ticked on the Google screen. Connect again and tick both Gmail boxes.' },
  client: { text: 'Google did not accept the app\'s OAuth client. Check GOOGLE_OAUTH_CLIENT_ID, the secret and the redirect URL (docs/GMAIL_SETUP.md), then connect again.' },
  unknown: { text: 'Gmail couldn\'t connect. Try again; if it keeps failing, the app log has the details.' },
};

// Tabler alert: icon, heading, text, optional buttons.
function alertBox(tone, iconName, title, text, ...actions) {
  return el('div', { class: `alert alert-${tone}`, role: tone === 'danger' ? 'alert' : 'status' }, icon(iconName, 'icon alert-icon'),
    el('h4', { class: 'alert-heading', text: title }), text ? el('div', { class: 'alert-description' }, text) : null,
    actions.filter(Boolean).length ? el('div', { class: 'btn-list' }, actions) : null);
}

function oauthBanner() {
  const e = OAUTH_ERRORS[oauthError] || OAUTH_ERRORS.unknown;
  return alertBox('danger', 'alert', 'Gmail is not connected', e.text,
    el('a', { class: 'btn btn-sm btn-primary', href: '/oauth/google/start' }, icon('refresh'), 'Retry'),
    e.link ? el('a', { class: 'btn btn-sm', href: e.link[1], target: '_blank', rel: 'noopener noreferrer' }, e.link[0], icon('external')) : null);
}

const SECTIONS = [['gmail', 'Gmail', 'mail'], ['sending', 'Sending', 'send'], ['schedule', 'Schedule and limits', 'calendar'], ['research', 'Research depth', 'search'], ['icp', 'Company fit (ICP)', 'target'], ['alerts', 'Job alerts', 'bell'], ['targets', 'Targets', 'target'], ['models', 'Models and budget', 'wallet'], ['resume', 'Resume', 'file'], ['suppression', 'Do not contact', 'ban']];

// One settings group = one Tabler card. With a form, the form wraps body and footer (display: contents) so Save sits in the card footer.
function section(id, title, { intro, body = [], form = null, footer = [] } = {}) {
  const bodyEl = el('div', { class: 'card-body' }, intro ? el('p', { class: 'text-secondary', text: intro }) : null, ...body);
  const footEl = footer.filter(Boolean).length ? el('div', { class: 'card-footer d-flex flex-wrap gap-2 justify-content-end' }, footer) : null;
  let inner = [bodyEl, footEl];
  if (form) { form.classList.add('d-contents'); form.append(...inner.filter(Boolean)); inner = [form]; }
  return el('section', { class: 'card', id, 'aria-labelledby': `${id}-h` },
    el('div', { class: 'card-header' }, el('h2', { class: 'card-title', id: `${id}-h`, text: title })), ...inner);
}

function field(label, input, { help, id } = {}) {
  const err = el('div', { class: 'field-error', id: `${id}-err`, 'aria-live': 'polite' });
  input.id = id; input.name = id;
  input.classList.add(input.tagName === 'SELECT' ? 'form-select' : 'form-control');
  input.setAttribute('aria-describedby', help ? `${id}-hint ${id}-err` : `${id}-err`);
  return el('div', { class: 'field' }, el('label', { class: 'form-label', for: id }, label), input, help ? el('small', { class: 'form-hint', id: `${id}-hint`, text: help }) : null, err);
}
const grid = (...fields) => el('div', { class: 'row g-3' }, fields.map((f) => el('div', { class: 'col-md-6' }, f)));
const saveBtn = () => el('button', { type: 'submit', class: 'btn btn-primary' }, 'Save');

// Save one group of settings; a server validation error is shown next to the right field.
async function saveGroup(btn, patch, form, okMsg = 'Saved') {
  for (const e of form.querySelectorAll('.field-error')) e.textContent = '';
  for (const i of form.querySelectorAll('[aria-invalid]')) i.removeAttribute('aria-invalid');
  await withBusy(btn, 'Saving', async () => {
    try {
      const out = await api('PUT', '/api/settings', patch);
      D.settings = out.settings;
      toast(okMsg);
    } catch (err) {
      const guess = { icp: 'icpThreshold', 'send cap': 'sendCapPerDay', funded: 'fundedPerDay', daily: 'dailyLimit', follow: 'followupDays', schedule: 'scheduleTime', budget: patch.monthlyBudgetUsd != null ? 'monthlyBudgetUsd' : 'dailyBudgetUsd' };
      const key = Object.entries(guess).find(([w]) => err.message.toLowerCase().includes(w))?.[1];
      const input = key && form.querySelector(`#${key}`);
      if (input) { input.setAttribute('aria-invalid', 'true'); form.querySelector(`#${key}-err`).textContent = err.message; input.focus(); } else toast(err.message, { tone: 'bad' });
    }
  });
}

function gmailSection() {
  const g = D.gmail;
  const body = [];
  const footer = [];
  if (oauthError && !g.connected) body.push(oauthBanner());
  if (D.mode === 'mock') {
    body.push(alertBox('info', 'info', 'Demo mailbox', 'In demo mode drafts go to a pretend mailbox inside the app. Add the API key and Google OAuth client to .env to use your real Gmail (docs/GMAIL_SETUP.md).'));
  } else if (g.connected) {
    const left = g.testingExpiresAt ? Math.ceil((new Date(g.testingExpiresAt) - Date.now()) / 86400_000) : null;
    body.push(el('dl', { class: 'kv mb-3' },
      el('dt', { text: 'Status' }), el('dd', {}, statusDot('green', 'Connected')),
      el('dt', { text: 'Account' }), el('dd', { text: g.email || '' }),
      el('dt', { text: 'Connected' }), el('dd', { text: fmtDate(g.connectedAt) }),
      g.testingExpiresAt ? [el('dt', { text: 'Expires' }), el('dd', {}, `${fmtDate(g.testingExpiresAt)} `, badge(left <= 1 ? 'red' : 'yellow', left > 0 ? `in ${left} day${left === 1 ? '' : 's'}` : 'expired'),
        el('div', { class: 'small text-secondary', text: 'While your Google consent screen is in Testing, Google ends the sign-in after 7 days. Press Reconnect then.' }))] : null,
      el('dt', { text: 'Permissions' }), el('dd', { class: 'small', text: 'Create drafts, read mail status, and send one email when you press Send on the review screen. Nothing is ever sent on its own.' })));
    footer.push(el('button', { type: 'button', class: 'btn btn-outline-danger me-auto', onclick: disconnect }, icon('power'), 'Disconnect'),
      el('a', { class: 'btn', href: '/oauth/google/start' }, icon('refresh'), 'Reconnect'));
  } else {
    body.push(el('p', { class: 'mb-0', text: 'Not connected. Until you connect, "Create Gmail draft" downloads a .eml file instead.' }));
    if (D.gmailConfigured) footer.push(el('a', { class: oauthError ? 'btn' : 'btn btn-primary', href: '/oauth/google/start' }, icon('mail'), 'Connect Gmail'));
    else body.push(el('div', { class: 'mt-3' }, alertBox('warning', 'alert', 'Google OAuth client not set', 'Set GOOGLE_OAUTH_CLIENT_ID, GOOGLE_OAUTH_CLIENT_SECRET and TOKEN_ENC_KEY in .env, restart the app, then come back here. Steps are in docs/GMAIL_SETUP.md.')));
  }
  return section('gmail', 'Gmail', { intro: 'Emails go out from your Gmail with your resume attached, only when you press Send on the review screen (or send the draft from Gmail yourself).', body, footer });
}

async function disconnect() {
  const ok = await confirmDialog({ title: 'Disconnect Gmail?', body: 'The saved sign-in is deleted. Drafts already in Gmail stay there. Sent and reply tracking stops until you reconnect.', confirm: 'Disconnect', danger: true });
  if (!ok) return;
  await act(null, 'Disconnecting', () => api('POST', '/api/gmail/disconnect'), { ok: 'Gmail disconnected' });
  await load();
}

function scheduleSection() {
  const s = D.settings;
  const form = el('form', { novalidate: true });
  const time = el('input', { type: 'time', value: s.scheduleTime, required: true });
  const limit = el('input', { type: 'number', min: 0, max: 50, step: 1, value: s.dailyLimit, inputmode: 'numeric' });
  const fu = el('input', { type: 'number', min: 2, max: 30, step: 1, value: s.followupDays, inputmode: 'numeric' });
  const funded = el('input', { type: 'number', min: 0, max: 50, step: 1, value: s.fundedPerDay ?? 0, inputmode: 'numeric' });
  const mixNote = el('div', { class: 'mix-note small text-secondary', 'aria-live': 'polite' });
  const mix = () => { const n = Number(limit.value) || 0; const f = Math.min(Number(funded.value) || 0, n); mixNote.textContent = `Mix: ${n - f} from job posts, ${f} recently funded startups (no job post; the email is about what they build, never the round).`; };
  limit.addEventListener('input', mix); funded.addEventListener('input', mix); mix();
  const btn = saveBtn();
  form.addEventListener('submit', (e) => { e.preventDefault(); saveGroup(btn, { scheduleTime: time.value, dailyLimit: Number(limit.value), fundedPerDay: Number(funded.value), followupDays: Number(fu.value) }, form).then(() => { if (D.settings.dailyLimit !== s.dailyLimit) refreshModes(); }); });
  const w = H?.worker;
  return section('schedule', 'Schedule and limits', { form, footer: [btn], body: [
    w ? el('div', { class: 'd-flex flex-wrap align-items-center gap-2 mb-3 small' }, w.alive ? statusDot('green', 'Worker running', { animated: true }) : badge('yellow', 'Worker stopped', { iconName: 'power' }),
      el('span', { class: 'text-secondary', text: w.alive ? 'Scheduled runs will happen.' : 'Start it with: docker compose up -d worker' })) : null,
    grid(
      field('Daily run time', time, { id: 'scheduleTime', help: `${H?.run?.tz || 'Asia/Kolkata'} time. The worker must be running.` }),
      field('Companies per day', limit, { id: 'dailyLimit', help: 'Researched and written each run (0-50)' }),
      field('Recently funded per day', funded, { id: 'fundedPerDay', help: 'Out of the companies per day; the rest come from job posts' }),
      field('Follow up after (days)', fu, { id: 'followupDays', help: 'No reply after this many days: a follow-up draft is prepared' })),
    mixNote] });
}

// Sending: the daily cap (25 by default), the optional warm-up, the gap between sends, and the bounce pause.
function sendingSection() {
  const st = D.send || {};
  const form = el('form', { novalidate: true });
  const cap = el('input', { type: 'number', min: 0, max: st.hardMax || 25, step: 1, value: st.ownerCap ?? '', placeholder: String(st.defaultCap || 25), inputmode: 'numeric' });
  const warm = el('input', { class: 'form-check-input', type: 'checkbox', role: 'switch', id: 'sendWarmup', checked: st.warmup || null });
  const btn = saveBtn();
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    saveGroup(btn, { sendCapPerDay: cap.value === '' ? null : Number(cap.value), sendWarmup: warm.checked }, form, 'Send limit saved').then(load);
  });
  const steps = (st.warmupSteps || [5, 10, 15]).map((n, i) => `week ${i + 1}${i === (st.warmupSteps || []).length - 1 ? '+' : ''}: ${n}`).join(', ');
  const body = [];
  if (st.paused) {
    body.push(alertBox('danger', 'alert', 'Sending is paused', `${st.paused.reason || 'A bounce or delivery failure was detected'} (${fmtDate(st.paused.at)}). The address is on the do-not-contact list. Check your Gmail inbox, then resume.`,
      el('button', { type: 'button', class: 'btn btn-sm btn-primary', onclick: (e) => resume(e.currentTarget) }, icon('play'), 'Resume sending')));
  }
  body.push(el('dl', { class: 'kv mb-3' },
    el('dt', { text: 'Today' }), el('dd', {}, `${st.sentToday ?? 0} of ${st.cap ?? 0} sent`, st.queued ? `, ${st.queued} queued` : '', ' ', meter(st.sentToday || 0, st.cap || 0, { title: 'Sent today vs limit' })),
    el('dt', { text: 'Warm-up' }), el('dd', {}, st.warmup
      ? [st.firstSentAt ? `On. Week ${st.week} since your first send (${fmtDate(st.firstSentAt)}). ` : 'On. Week 1 starts with your first send. ', el('span', { class: 'text-secondary', text: steps })]
      : 'Off: the daily limit applies from day one.'),
    el('dt', { text: 'Spacing' }), el('dd', { text: `At least ${st.gapMinutes ?? 4} minutes between sends. A Send pressed sooner is queued and goes out at its slot.` })));
  body.push(grid(field('Your daily limit', cap, { id: 'sendCapPerDay', help: `Leave empty for the default of ${st.defaultCap || 25}. Up to ${st.hardMax || 25} a day.` })));
  body.push(el('label', { class: 'form-check form-switch mt-3 mb-1', for: 'sendWarmup' }, warm, el('span', { class: 'form-check-label fw-medium', text: 'Warm-up schedule' })),
    el('div', { class: 'form-hint', text: `Optional. When on, a new Gmail account sends at most ${steps} until the schedule ends, then your daily limit.` }));
  return section('sending', 'Sending', { form, footer: [btn], intro: 'Each email is sent only when you press Send on its review screen, after a confirm that names the recipient. Plain text plus your resume, one recipient, no tracking.', body });
}

async function resume(btn) {
  const ok = await confirmDialog({ title: 'Resume sending?', body: 'Queued emails go out again, one every few minutes. Make sure the bounce was looked at first.', confirm: 'Resume sending' });
  if (!ok) return;
  const out = await act(btn, 'Resuming', () => api('POST', '/api/send/resume'), { ok: (o) => `Sending resumed${o.requeued ? `; ${o.requeued} queued email${o.requeued === 1 ? '' : 's'} will go out` : ''}` });
  if (out) await load();
}

// Research depth: how much paid web search each company may use. Estimates come from the server (GET /api/settings researchModes).
function researchSection() {
  const box = el('div');
  const draw = () => {
    const cur = D.settings.researchMode || 'free';
    const m = D.researchModes.find((x) => x.key === cur) || D.researchModes[0];
    const seg = el('div', { class: 'nav nav-segmented', role: 'group', 'aria-label': 'Research depth' },
      D.researchModes.map((x) => el('button', { type: 'button', class: `nav-link${x.key === cur ? ' active' : ''}`, 'aria-pressed': String(x.key === cur), onclick: (e) => setMode(e.currentTarget, x.key) },
        `${x.label} ~${inr(x.perCompanyUsd, D.usdToInr)}`)));
    box.replaceChildren(seg,
      el('p', { class: 'mt-3 mb-1' }, el('strong', { text: `${m.label}: ` }), m.hint),
      el('p', { class: 'small text-secondary mb-1', text: `About ${usd(m.perCompanyUsd)} (${inr(m.perCompanyUsd, D.usdToInr)}) per company, ${usd(m.perMonthUsd)} (${inr(m.perMonthUsd, D.usdToInr)}) a month at ${D.settings.dailyLimit} a day. Search cap: ${m.caps.searchesPerCompany} per company${m.caps.searchesPerDay != null ? `, ${m.caps.searchesPerDay} a day` : ''}.` }),
      el('p', { class: 'small text-secondary mb-0', text: 'Any single company can still get a deep look from its page ("Deep research", about ₹3).' }));
  };
  async function setMode(btn, key) {
    if (key === D.settings.researchMode) return;
    await withBusy(btn, 'Saving', async () => {
      try { const out = await api('PUT', '/api/settings', { researchMode: key }); D.settings = out.settings; toast(`Research depth: ${key}`); draw(); } catch (err) { toast(err.message, { tone: 'bad' }); }
    });
  }
  draw();
  researchSection.redraw = draw;
  return section('research', 'Research depth', { intro: 'Web search is the main cost ($10 per 1,000 searches). Reading web pages is free apart from tokens.', body: [box] });
}

async function refreshModes() {
  try { const d = await api('GET', '/api/settings'); D.researchModes = d.researchModes; researchSection.redraw?.(); } catch { /* keep old estimates */ }
}

// Job-alert emails: which portals' alert mails the agent may read (read-only) from the connected Gmail.
// ICP + credibility score: the threshold, the website-search toggle and the keyword lists behind the score.
function icpSection() {
  const s = D.settings;
  const form = el('form', { novalidate: true });
  const threshold = el('input', { type: 'number', min: 0, max: 100, step: 1, value: s.icpThreshold, inputmode: 'numeric' });
  const search = el('input', { class: 'form-check-input', type: 'checkbox', role: 'switch', id: 'allowWebsiteSearch', checked: s.websiteSearchOn || null });
  const labels = D.icpRuleLabels || {};
  const areas = Object.fromEntries(Object.keys(labels).map((k) => { const t = el('textarea', { rows: 3 }); t.value = (s.icpRules?.[k] || []).join(', '); return [k, t]; }));
  const btn = saveBtn();
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    saveGroup(btn, { icpThreshold: Number(threshold.value), allowWebsiteSearch: search.checked, icpRules: Object.fromEntries(Object.entries(areas).map(([k, t]) => [k, t.value])) }, form, 'Company fit saved');
  });
  const reset = el('button', { type: 'button', class: 'btn btn-ghost-secondary', onclick: async (e) => {
    if (!(await confirmDialog({ title: 'Reset the ICP rules?', body: 'Every keyword list goes back to the defaults. The threshold and the search switch stay as they are.', confirm: 'Reset' }))) return;
    const out = await act(e.currentTarget, 'Resetting', () => api('PUT', '/api/settings', { icpRules: null }), { ok: 'Rules reset' });
    if (out) { D.settings = out.settings; for (const [k, t] of Object.entries(areas)) t.value = (D.settings.icpRules?.[k] || []).join(', '); }
  } }, 'Reset rules');
  return section('icp', 'Company fit (ICP)', { form, footer: [reset, btn],
    intro: 'Every company gets a 0-100 score before any research money is spent: real company (25), builds software (20), startup stage (20), hires engineers (20) and fit (15). Only companies at or above the threshold are researched and written to. Staffing agencies, IT services, training institutes, non-software and hardware businesses, big companies, rumours and scam posts are skipped with the reason shown; you can un-skip any of them.',
    body: [
      grid(field('Research only at or above', threshold, { id: 'icpThreshold', help: 'Score 0-100 (default 65)' })),
      el('label', { class: 'form-check form-switch mt-3 mb-1', for: 'allowWebsiteSearch' }, search, el('span', { class: 'form-check-label fw-medium', text: 'Allow 1 search to find a website' })),
      el('p', { class: 'small text-secondary', text: `When the funding article, job board and likely domains do not give a company's website, spend one web search (${(D.webSearchUsd).toFixed(2)}) on it, only if it passes the quick ICP pre-check. Default: on in Lean and Deep, off in Free.` }),
      el('details', { class: 'mt-2' }, el('summary', { class: 'fw-medium', style: 'cursor:pointer', text: 'Edit the ICP rules (keyword lists)' }),
        el('p', { class: 'small text-secondary mt-2', text: 'Comma separated, case does not matter. Matching is on whole words and phrases.' }),
        el('div', { class: 'row g-3' }, Object.entries(areas).map(([k, t]) => el('div', { class: 'col-md-6' }, field(labels[k], t, { id: `icp-${k}` })))))] });
}

function alertsSection() {
  const on = new Set(D.settings.alertPlatforms || []);
  const form = el('form', { novalidate: true });
  const boxes = D.alertPlatforms.map((p) => {
    const input = el('input', { class: 'form-check-input', type: 'checkbox', value: p.key, checked: on.has(p.key) || null });
    return el('div', { class: 'col-sm-6 col-lg-4' }, el('label', { class: 'form-check form-switch mb-0', title: p.senders.join(', ') }, input, el('span', { class: 'form-check-label', text: p.label })));
  });
  const btn = saveBtn();
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    saveGroup(btn, { alertPlatforms: [...form.querySelectorAll('input:checked')].map((i) => i.value) }, form);
  });
  const status = D.gmail.connected || D.mode === 'mock' ? null
    : alertBox('info', 'info', 'Gmail not connected', 'Connect Gmail to read job alerts. Until then this source is skipped.');
  return section('alerts', 'Job alerts', { form, footer: [btn],
    intro: 'The agent reads alert emails from these portals in your Gmail (last 3 days, read-only: never moved, labelled or deleted) and adds matching jobs. Links in them are kept as "Apply" links and never opened.',
    body: [status, el('div', { class: 'row g-3' }, boxes),
      el('div', { class: 'hr-text hr-text-start' }, 'Set up alerts'),
      el('ol', { class: 'small text-secondary mb-0 ps-3' }, (D.alertsHelp || []).map((t) => el('li', { text: t }))),
      el('div', { class: 'hr-text hr-text-start' }, 'Job search APIs'),
      el('ul', { class: 'list-unstyled small mb-0' }, Object.values(D.jobApis || {}).map((a) => el('li', { class: 'd-flex align-items-center gap-2 mb-1' },
        a.on ? badge('green', 'On', { iconName: 'check' }) : badge('secondary', 'Off', { iconName: 'key' }), el('span', { text: a.note }))))] });
}

function targetsSection() {
  const s = D.settings;
  const form = el('form', { novalidate: true });
  const roles = el('textarea', { rows: 6 }); roles.value = s.targetRoles.join('\n');
  const locs = el('textarea', { rows: 6 }); locs.value = s.locations.join('\n');
  const btn = saveBtn();
  form.addEventListener('submit', (e) => { e.preventDefault(); saveGroup(btn, { targetRoles: roles.value, locations: locs.value }, form); });
  return section('targets', 'Targets', { form, footer: [btn], intro: 'Discovery looks for these roles in these places.',
    body: [grid(field('Target roles', roles, { id: 'targetRoles', help: 'One per line' }), field('Locations', locs, { id: 'locations', help: 'One per line' }))] });
}

function modelsSection() {
  const s = D.settings;
  const sp = H?.spend || {};
  const form = el('form', { novalidate: true });
  const models = Object.keys(D.prices);
  const sel = (k) => el('select', {}, models.map((m) => el('option', { value: m, selected: s.models[k] === m || null, text: `${m} ($${D.prices[m].input}/$${D.prices[m].output} per M tokens)` })));
  const selects = Object.fromEntries(['discover', 'research', 'writer', 'checker'].map((k) => [k, sel(k)]));
  const daily = el('input', { type: 'number', min: 0, max: 1000, step: 0.01, value: s.dailyBudgetUsd });
  const monthly = el('input', { type: 'number', min: 0, max: 1000, step: 0.01, value: s.monthlyBudgetUsd });
  const presetRow = el('div', { class: 'd-flex flex-wrap align-items-center gap-2 mb-3' }, el('span', { class: 'small text-secondary', text: 'Presets:' }),
    Object.keys(D.presets).map((p) => el('button', { type: 'button', class: 'btn btn-sm', onclick: (e) => {
      for (const [k, v] of Object.entries(D.presets[p])) selects[k].value = v;
      toast(`Preset "${p}" filled in. Press Save to keep it.`, { tone: 'info' });
      e.currentTarget.blur();
    } }, p === 'all-haiku' ? 'All Haiku (cheapest)' : p === 'sonnet-writing' ? 'Sonnet for writing' : p)));
  const mini = (iconName, label, value, max, hint) => el('div', { class: 'col-md-6' }, el('div', { class: 'card card-sm kpi h-100' }, el('div', { class: 'card-body' },
    el('div', { class: 'subheader d-flex align-items-center gap-1' }, icon(iconName, 'icon icon-sm'), label),
    el('div', { class: 'kpi-value' }, usd(value), el('small', { text: ` of ${usd(max)}` })), meter(value || 0, max), hint ? el('div', { class: 'small text-secondary mt-2', text: hint }) : null)));
  const btn = saveBtn();
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    saveGroup(btn, {
      dailyBudgetUsd: Number(daily.value), monthlyBudgetUsd: Number(monthly.value),
      models: Object.fromEntries(Object.entries(selects).map(([k, v]) => [k, v.value])),
    }, form);
  });
  return section('models', 'Models and budget', { form, footer: [btn], body: [
    el('div', { class: 'row g-3 mb-3' },
      mini('wallet', 'Today', sp.todayUsd, s.dailyBudgetUsd),
      mini('calendar', 'This month', sp.monthUsd, s.monthlyBudgetUsd, `About ${usd(sp.avgPerCompanyUsd)} (${inr(sp.avgPerCompanyUsd, D.usdToInr)}) per company so far${H?.key?.mock ? ', simulated' : ''}`)),
    grid(
      field('Daily budget (USD)', daily, { id: 'dailyBudgetUsd', help: 'Shown on Today; turns red when passed' }),
      field('Monthly budget (USD)', monthly, { id: 'monthlyBudgetUsd', help: 'Your prepaid credit, for example' })),
    el('div', { class: 'hr-text hr-text-start' }, 'Models per stage'), presetRow,
    grid(field('Discover', selects.discover, { id: 'm-discover' }), field('Research', selects.research, { id: 'm-research' }),
      field('Write email', selects.writer, { id: 'm-writer' }), field('Fact check', selects.checker, { id: 'm-checker' })),
    el('p', { class: 'small text-secondary mt-3 mb-0', text: `Web search costs $${(D.webSearchUsd * 1000).toFixed(0)} per 1,000 searches. Deep mode caps: ${D.limits.maxSearchesPerCompany} searches, ${D.limits.maxFetchesPerCompany} page fetches per company. Free and Lean: see Research depth.` })] });
}

function resumeSection() {
  const s = D.settings;
  const input = el('input', { class: 'form-check-input', type: 'checkbox', role: 'switch', checked: s.tailorResume || null, id: 'tailorResume' });
  input.addEventListener('change', async () => {
    input.disabled = true;
    try {
      const out = await api('PUT', '/api/settings', { tailorResume: input.checked });
      D.settings = out.settings;
      toast(input.checked ? 'Each email will attach a resume tailored to the job' : 'Every email will attach your base resume');
    } catch (err) { input.checked = !input.checked; toast(err.message, { tone: 'bad' }); }
    input.disabled = false;
  });
  return section('resume', 'Resume', { body: [
    el('dl', { class: 'kv' }, el('dt', { text: 'Base resume' }), el('dd', { class: 'small', text: D.resumePdfPath || 'not set' })),
    el('label', { class: 'form-check form-switch mt-3 mb-2', for: 'tailorResume' }, input, el('span', { class: 'form-check-label fw-medium', text: 'Tailor resume per job' })),
    el('p', { class: 'small text-secondary mb-0', text: 'Tailoring only reorders your skills, picks the 3-4 most relevant projects and moves the most relevant bullet to the top of each job. It never adds a skill, number, employer or project: the result is checked word by word against your base resume before the PDF is made. You can switch any single company back to the base resume on its page.' })] });
}

async function suppressionSection() {
  const list = el('div', { class: 'mt-3' }, skeleton('line', 2));
  const input = el('input', { class: 'form-control', type: 'text', placeholder: 'company.com', 'aria-label': 'Domain to block' });
  const err = el('div', { class: 'field-error', 'aria-live': 'polite' });
  const form = el('form', { novalidate: true, class: 'input-group', style: 'max-width:440px' }, input, el('button', { type: 'submit', class: 'btn' }, icon('ban'), 'Add'));
  form.addEventListener('submit', async (e) => {
    e.preventDefault(); err.textContent = '';
    if (!input.value.trim()) { err.textContent = 'Enter a domain'; return; }
    await withBusy(form.querySelector('button'), 'Adding', async () => {
      try { await api('POST', '/api/suppression', { domain: input.value.trim() }); input.value = ''; toast('Added to do-not-contact'); await fill(); } catch (ex) { err.textContent = ex.message; }
    });
  });
  async function fill() {
    const { items } = await api('GET', '/api/suppression');
    list.replaceChildren(items.length ? el('div', { class: 'table-responsive border rounded' }, el('table', { class: 'table table-vcenter card-table mb-0' }, el('tbody', {}, items.map((s) => el('tr', {},
      el('td', { class: 'wrap-any' }, el('strong', { text: s.domain })), el('td', { class: 'text-secondary small wrap-any', text: s.reason || '' }), el('td', { class: 'small text-secondary text-nowrap', text: fmtDate(s.created_at) }),
      el('td', { class: 'text-end' }, el('button', { type: 'button', class: 'btn btn-sm btn-ghost-danger', onclick: async (e) => {
        if (!(await confirmDialog({ title: `Remove ${s.domain}?`, body: 'Drafts to this domain will be allowed again.', confirm: 'Remove', danger: true }))) return;
        await act(e.currentTarget, 'Removing', () => api('DELETE', `/api/suppression/${encodeURIComponent(s.domain)}`), { ok: `${s.domain} removed` });
        fill();
      } }, 'Remove')))))))
      : el('p', { class: 'text-secondary small mb-0', text: 'Empty. Domains land here automatically when a reply says "not interested", "unsubscribe" and similar.' }));
  }
  fill().catch((e2) => list.replaceChildren(el('p', { class: 'text-secondary', text: e2.message })));
  return section('suppression', 'Do not contact', { intro: 'Nothing is ever drafted to these domains.', body: [form, err, list] });
}

async function render() {
  const nav = el('nav', { class: 'list-group list-group-transparent settings-nav', 'aria-label': 'Settings sections' },
    SECTIONS.map(([id, t, ic]) => el('a', { class: 'list-group-item list-group-item-action d-flex align-items-center gap-2', href: `#${id}` }, icon(ic, 'icon text-secondary'), t)));
  main.replaceChildren(
    pageHeader({ pretitle: 'Preferences', title: 'Settings' }),
    el('div', { class: 'row g-3 g-lg-4' },
      el('div', { class: 'col-lg-3' }, nav),
      el('div', { class: 'col-lg-9 settings-cards' }, gmailSection(), sendingSection(), scheduleSection(), researchSection(), icpSection(), alertsSection(), targetsSection(), modelsSection(), resumeSection(), await suppressionSection())));
  main.setAttribute('aria-busy', 'false');
  revealOnce(main);
  if (location.hash) document.querySelector(location.hash)?.scrollIntoView();
}

async function load() {
  try {
    [D, H] = await Promise.all([api('GET', '/api/settings'), api('GET', '/api/home').catch(() => null)]);
    modeChips(chips, D);
    const q0 = new URLSearchParams(location.search);
    if (q0.get('gmail') === 'error') oauthError = q0.get('reason') || 'unknown';
    await render();
    const q = new URLSearchParams(location.search);
    if (q.get('gmail') === 'connected') toast(`Gmail connected${D.gmail.email ? `: ${D.gmail.email}` : ''}`);
    if (q.get('gmail') === 'mock') toast('Demo mode uses a pretend mailbox, so there is nothing to connect.', { tone: 'info' });
    if (q.has('gmail')) history.replaceState(null, '', `/settings${location.hash}`);
  } catch (err) {
    main.replaceChildren(el('div', { class: 'card' }, emptyState({ iconName: 'alert', title: 'Could not load settings', text: err.message })));
  }
}

main.replaceChildren(el('div', { class: 'card card-body' }, skeleton('line', 6)));
load();
