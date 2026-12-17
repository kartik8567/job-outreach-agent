// Settings: Gmail, schedule and limits, targets, models and budget, resume, do-not-contact list.
import { el, icon, api, header, modeChips, toast, act, confirmDialog, withBusy, skeleton, emptyState, usd, inr, fmtDate, meter, revealOnce } from './app.js?v=20261218b';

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

function oauthBanner() {
  const e = OAUTH_ERRORS[oauthError] || OAUTH_ERRORS.unknown;
  return el('div', { class: 'banner bad', role: 'alert' }, icon('alert'),
    el('div', { class: 'grow' }, el('div', { class: 't', text: 'Gmail is not connected' }), el('div', { text: e.text }),
      e.link ? el('a', { href: e.link[1], target: '_blank', rel: 'noopener noreferrer', style: 'display:inline-flex;gap:4px;align-items:center;margin-top:4px' }, e.link[0], icon('external')) : null),
    el('div', { class: 'row' }, el('a', { class: 'btn small primary', href: '/oauth/google/start' }, icon('refresh'), 'Retry')));
}

const SECTIONS = [['gmail', 'Gmail'], ['schedule', 'Schedule and limits'], ['research', 'Research depth'], ['alerts', 'Job alerts'], ['targets', 'Targets'], ['models', 'Models and budget'], ['resume', 'Resume'], ['suppression', 'Do not contact']];

function section(id, title, intro, ...body) {
  return el('section', { class: 'card card-body', id, 'aria-labelledby': `${id}-h` },
    el('h2', { id: `${id}-h`, text: title }), intro ? el('p', { class: 'muted small', style: 'margin:4px 0 16px', text: intro }) : null, ...body);
}

function field(label, input, { help, id } = {}) {
  const err = el('div', { class: 'field-error', id: `${id}-err`, 'aria-live': 'polite' });
  input.id = id; input.name = id; input.setAttribute('aria-describedby', `${id}-err`);
  return el('div', { class: 'field' }, el('label', { for: id }, label, help ? el('span', { class: 'help', text: help }) : null), input, err);
}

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
      const guess = { funded: 'fundedPerDay', daily: 'dailyLimit', follow: 'followupDays', schedule: 'scheduleTime', budget: patch.monthlyBudgetUsd != null ? 'monthlyBudgetUsd' : 'dailyBudgetUsd' };
      const key = Object.entries(guess).find(([w]) => err.message.toLowerCase().includes(w))?.[1];
      const input = key && form.querySelector(`#${key}`);
      if (input) { input.setAttribute('aria-invalid', 'true'); form.querySelector(`#${key}-err`).textContent = err.message; input.focus(); } else toast(err.message, { tone: 'bad' });
    }
  });
}

function gmailSection() {
  const g = D.gmail;
  const parts = [];
  if (oauthError && !g.connected) parts.push(oauthBanner());
  if (D.mode === 'mock') {
    parts.push(el('div', { class: 'banner info' }, icon('info'), el('div', { class: 'grow' }, el('div', { class: 't', text: 'Demo mailbox' }),
      el('div', { text: 'In demo mode drafts go to a pretend mailbox inside the app. Add the API key and Google OAuth client to .env to use your real Gmail (docs/GMAIL_SETUP.md).' }))));
  } else if (g.connected) {
    const left = g.testingExpiresAt ? Math.ceil((new Date(g.testingExpiresAt) - Date.now()) / 86400_000) : null;
    parts.push(el('dl', { class: 'kv' },
      el('dt', { text: 'Status' }), el('dd', {}, el('span', { class: 'pill tone-good' }, el('span', { class: 'dot good' }), 'Connected')),
      el('dt', { text: 'Account' }), el('dd', { text: g.email || '' }),
      el('dt', { text: 'Connected' }), el('dd', { text: fmtDate(g.connectedAt) }),
      g.testingExpiresAt ? [el('dt', { text: 'Expires' }), el('dd', {}, `${fmtDate(g.testingExpiresAt)} `, el('span', { class: left <= 1 ? 'pill tone-bad' : 'pill tone-warn', text: left > 0 ? `in ${left} day${left === 1 ? '' : 's'}` : 'expired' }),
        el('div', { class: 'small muted', text: 'While your Google consent screen is in Testing, Google ends the sign-in after 7 days. Press Reconnect then.' }))] : null,
      el('dt', { text: 'Permissions' }), el('dd', { class: 'small', text: 'Create drafts and read mail status only. The app cannot send.' })),
    el('div', { class: 'save-row' },
      el('a', { class: 'btn', href: '/oauth/google/start' }, icon('refresh'), 'Reconnect'),
      el('button', { type: 'button', class: 'danger', onclick: disconnect }, icon('power'), 'Disconnect')));
  } else {
    parts.push(el('p', { text: 'Not connected. Until you connect, "Create Gmail draft" downloads a .eml file instead.' }),
      D.gmailConfigured
        ? el('a', { class: oauthError ? 'btn' : 'btn primary', href: '/oauth/google/start' }, icon('mail'), 'Connect Gmail')
        : el('div', { class: 'banner warn' }, icon('alert'), el('div', { class: 'grow' }, el('div', { class: 't', text: 'Google OAuth client not set' }),
          el('div', { text: 'Set GOOGLE_OAUTH_CLIENT_ID, GOOGLE_OAUTH_CLIENT_SECRET and TOKEN_ENC_KEY in .env, restart the app, then come back here. Steps are in docs/GMAIL_SETUP.md.' }))));
  }
  return section('gmail', 'Gmail', 'Emails become drafts in your Gmail with your resume attached. You read each one and press Send yourself.', parts);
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
  const mixNote = el('div', { class: 'hint small muted', 'aria-live': 'polite' });
  const mix = () => { const n = Number(limit.value) || 0; const f = Math.min(Number(funded.value) || 0, n); mixNote.textContent = `Mix: ${n - f} from job posts, ${f} recently funded startups (no job post; the email congratulates them on the round).`; };
  limit.addEventListener('input', mix); funded.addEventListener('input', mix); mix();
  form.append(el('div', { class: 'form-grid' },
    field('Daily run time', time, { id: 'scheduleTime', help: `${H?.run?.tz || 'Asia/Kolkata'} time. The worker must be running.` }),
    field('Companies per day', limit, { id: 'dailyLimit', help: 'Researched and written each run (0-50)' }),
    field('Recently funded per day', funded, { id: 'fundedPerDay', help: 'Out of the companies per day; the rest come from job posts' }),
    field('Follow up after (days)', fu, { id: 'followupDays', help: 'No reply after this many days: a follow-up draft is prepared' })),
    mixNote,
    el('div', { class: 'save-row' }, el('button', { type: 'submit', class: 'primary' }, 'Save')));
  form.addEventListener('submit', (e) => { e.preventDefault(); saveGroup(form.querySelector('button[type=submit]'), { scheduleTime: time.value, dailyLimit: Number(limit.value), fundedPerDay: Number(funded.value), followupDays: Number(fu.value) }, form).then(() => { if (D.settings.dailyLimit !== s.dailyLimit) refreshModes(); }); });
  const w = H?.worker;
  return section('schedule', 'Schedule and limits', null,
    w ? el('p', { class: 'small row', style: 'margin:4px 0 16px' }, w.alive ? el('span', { class: 'pill tone-good' }, el('span', { class: 'dot good' }), 'Worker running') : el('span', { class: 'pill tone-warn' }, icon('power'), 'Worker stopped'),
      w.alive ? 'Scheduled runs will happen.' : 'Start it with: docker compose up -d worker') : null,
    form);
}

// Research depth: how much paid web search each company may use. Estimates come from the server (GET /api/settings researchModes).
function researchSection() {
  const box = el('div');
  const draw = () => {
    const cur = D.settings.researchMode || 'free';
    const m = D.researchModes.find((x) => x.key === cur) || D.researchModes[0];
    const seg = el('div', { class: 'seg', role: 'group', 'aria-label': 'Research depth' },
      D.researchModes.map((x) => el('button', { type: 'button', 'aria-pressed': String(x.key === cur), onclick: (e) => setMode(e.currentTarget, x.key) },
        `${x.label} ~${inr(x.perCompanyUsd, D.usdToInr)}`)));
    box.replaceChildren(seg,
      el('p', { class: 'small', style: 'margin:12px 0 4px' }, el('b', { text: `${m.label}: ` }), m.hint),
      el('p', { class: 'small muted', text: `About ${usd(m.perCompanyUsd)} (${inr(m.perCompanyUsd, D.usdToInr)}) per company, ${usd(m.perMonthUsd)} (${inr(m.perMonthUsd, D.usdToInr)}) a month at ${D.settings.dailyLimit} a day. Search cap: ${m.caps.searchesPerCompany} per company${m.caps.searchesPerDay != null ? `, ${m.caps.searchesPerDay} a day` : ''}.` }),
      el('p', { class: 'small muted', text: 'Any single company can still get a deep look from its page ("Deep research", about ₹3).' }));
  };
  async function setMode(btn, key) {
    if (key === D.settings.researchMode) return;
    await withBusy(btn, 'Saving', async () => {
      try { const out = await api('PUT', '/api/settings', { researchMode: key }); D.settings = out.settings; toast(`Research depth: ${key}`); draw(); } catch (err) { toast(err.message, { tone: 'bad' }); }
    });
  }
  draw();
  researchSection.redraw = draw;
  return section('research', 'Research depth', 'Web search is the main cost ($10 per 1,000 searches). Reading web pages is free apart from tokens.', box);
}

async function refreshModes() {
  try { const d = await api('GET', '/api/settings'); D.researchModes = d.researchModes; researchSection.redraw?.(); } catch { /* keep old estimates */ }
}

// Job-alert emails: which portals' alert mails the agent may read (read-only) from the connected Gmail.
function alertsSection() {
  const on = new Set(D.settings.alertPlatforms || []);
  const form = el('form', { novalidate: true });
  const boxes = D.alertPlatforms.map((p) => {
    const input = el('input', { type: 'checkbox', value: p.key, checked: on.has(p.key) || null });
    return el('label', { class: 'switch', title: p.senders.join(', ') }, input, p.label);
  });
  form.append(el('div', { class: 'row', style: 'flex-wrap:wrap;gap:12px 20px' }, boxes),
    el('div', { class: 'save-row' }, el('button', { type: 'submit', class: 'primary' }, 'Save')));
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    saveGroup(form.querySelector('button[type=submit]'), { alertPlatforms: [...form.querySelectorAll('input:checked')].map((i) => i.value) }, form);
  });
  const status = D.gmail.connected || D.mode === 'mock' ? null
    : el('div', { class: 'banner info', style: 'margin-bottom:12px' }, icon('info'), el('div', { class: 'grow', text: 'Connect Gmail to read job alerts. Until then this source is skipped.' }));
  return section('alerts', 'Job alerts', 'The agent reads alert emails from these portals in your Gmail (last 3 days, read-only: never moved, labelled or deleted) and adds matching jobs. Links in them are kept as "Apply" links and never opened.',
    status, form,
    el('h3', { text: 'Set up alerts', style: 'margin-top:16px' }),
    el('ol', { class: 'small' }, (D.alertsHelp || []).map((t) => el('li', { text: t }))));
}

function targetsSection() {
  const s = D.settings;
  const form = el('form', { novalidate: true });
  const roles = el('textarea', { rows: 6 }); roles.value = s.targetRoles.join('\n');
  const locs = el('textarea', { rows: 6 }); locs.value = s.locations.join('\n');
  form.append(el('div', { class: 'form-grid' },
    field('Target roles', roles, { id: 'targetRoles', help: 'One per line' }),
    field('Locations', locs, { id: 'locations', help: 'One per line' })),
    el('div', { class: 'save-row' }, el('button', { type: 'submit', class: 'primary' }, 'Save')));
  form.addEventListener('submit', (e) => { e.preventDefault(); saveGroup(form.querySelector('button[type=submit]'), { targetRoles: roles.value, locations: locs.value }, form); });
  return section('targets', 'Targets', 'Discovery looks for these roles in these places.', form);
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
  const presetRow = el('div', { class: 'row', style: 'margin-bottom:16px' }, el('span', { class: 'small muted', text: 'Presets:' }),
    Object.keys(D.presets).map((p) => el('button', { type: 'button', class: 'small', onclick: (e) => {
      for (const [k, v] of Object.entries(D.presets[p])) selects[k].value = v;
      toast(`Preset "${p}" filled in. Press Save to keep it.`, { tone: 'info' });
      e.currentTarget.blur();
    } }, p === 'all-haiku' ? 'All Haiku (cheapest)' : p === 'sonnet-writing' ? 'Sonnet for writing' : p)));
  form.append(
    el('div', { class: 'grid cols-2', style: 'margin-bottom:16px' },
      el('div', { class: 'stat card' }, el('div', { class: 'label' }, icon('wallet'), 'Today'),
        el('div', { class: 'value' }, usd(sp.todayUsd), el('span', { class: 'muted small', text: ` of ${usd(s.dailyBudgetUsd)}` })), meter(sp.todayUsd || 0, s.dailyBudgetUsd)),
      el('div', { class: 'stat card' }, el('div', { class: 'label' }, icon('calendar'), 'This month'),
        el('div', { class: 'value' }, usd(sp.monthUsd), el('span', { class: 'muted small', text: ` of ${usd(s.monthlyBudgetUsd)}` })), meter(sp.monthUsd || 0, s.monthlyBudgetUsd),
        el('div', { class: 'hint', text: `About ${usd(sp.avgPerCompanyUsd)} (${inr(sp.avgPerCompanyUsd, D.usdToInr)}) per company so far${H?.key?.mock ? ', simulated' : ''}` }))),
    el('div', { class: 'form-grid' },
      field('Daily budget (USD)', daily, { id: 'dailyBudgetUsd', help: 'Shown on Today; turns red when passed' }),
      field('Monthly budget (USD)', monthly, { id: 'monthlyBudgetUsd', help: 'Your prepaid credit, for example' })),
    el('h3', { text: 'Models per stage', style: 'margin-top:8px' }), presetRow,
    el('div', { class: 'form-grid' },
      field('Discover', selects.discover, { id: 'm-discover' }), field('Research', selects.research, { id: 'm-research' }),
      field('Write email', selects.writer, { id: 'm-writer' }), field('Fact check', selects.checker, { id: 'm-checker' })),
    el('p', { class: 'small muted', text: `Web search costs $${(D.webSearchUsd * 1000).toFixed(0)} per 1,000 searches. Deep mode caps: ${D.limits.maxSearchesPerCompany} searches, ${D.limits.maxFetchesPerCompany} page fetches per company. Free and Lean: see Research depth.` }),
    el('div', { class: 'save-row' }, el('button', { type: 'submit', class: 'primary' }, 'Save')));
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    saveGroup(form.querySelector('button[type=submit]'), {
      dailyBudgetUsd: Number(daily.value), monthlyBudgetUsd: Number(monthly.value),
      models: Object.fromEntries(Object.entries(selects).map(([k, v]) => [k, v.value])),
    }, form);
  });
  return section('models', 'Models and budget', null, form);
}

function resumeSection() {
  const s = D.settings;
  const input = el('input', { type: 'checkbox', role: 'switch', checked: s.tailorResume || null, id: 'tailorResume' });
  input.addEventListener('change', async () => {
    input.disabled = true;
    try {
      const out = await api('PUT', '/api/settings', { tailorResume: input.checked });
      D.settings = out.settings;
      toast(input.checked ? 'Each email will attach a resume tailored to the job' : 'Every email will attach your base resume');
    } catch (err) { input.checked = !input.checked; toast(err.message, { tone: 'bad' }); }
    input.disabled = false;
  });
  return section('resume', 'Resume', null,
    el('dl', { class: 'kv' }, el('dt', { text: 'Base resume' }), el('dd', { class: 'small', text: D.resumePdfPath || 'not set' })),
    el('div', { class: 'field', style: 'margin-top:16px' }, el('label', { class: 'switch' }, input, 'Tailor resume per job')),
    el('p', { class: 'small muted', text: 'Tailoring only reorders your skills, picks the 3-4 most relevant projects and moves the most relevant bullet to the top of each job. It never adds a skill, number, employer or project: the result is checked word by word against your base resume before the PDF is made. You can switch any single company back to the base resume on its page.' }));
}

async function suppressionSection() {
  const list = el('div', {}, skeleton('line', 2));
  const input = el('input', { type: 'text', placeholder: 'company.com', 'aria-label': 'Domain to block', style: 'flex:1;max-width:360px' });
  const err = el('div', { class: 'field-error', 'aria-live': 'polite' });
  const form = el('form', { class: 'row', novalidate: true }, input, el('button', { type: 'submit' }, icon('ban'), 'Add'));
  form.addEventListener('submit', async (e) => {
    e.preventDefault(); err.textContent = '';
    if (!input.value.trim()) { err.textContent = 'Enter a domain'; return; }
    await withBusy(form.querySelector('button'), 'Adding', async () => {
      try { await api('POST', '/api/suppression', { domain: input.value.trim() }); input.value = ''; toast('Added to do-not-contact'); await fill(); } catch (ex) { err.textContent = ex.message; }
    });
  });
  async function fill() {
    const { items } = await api('GET', '/api/suppression');
    list.replaceChildren(items.length ? el('div', { class: 'table-wrap' }, el('table', { class: 'simple' }, el('tbody', {}, items.map((s) => el('tr', {},
      el('td', {}, el('b', { text: s.domain })), el('td', { class: 'muted small', text: s.reason || '' }), el('td', { class: 'small muted', text: fmtDate(s.created_at) }),
      el('td', {}, el('button', { type: 'button', class: 'small ghost', onclick: async (e) => {
        if (!(await confirmDialog({ title: `Remove ${s.domain}?`, body: 'Drafts to this domain will be allowed again.', confirm: 'Remove', danger: true }))) return;
        await act(e.currentTarget, 'Removing', () => api('DELETE', `/api/suppression/${encodeURIComponent(s.domain)}`), { ok: `${s.domain} removed` });
        fill();
      } }, 'Remove')))))))
      : el('p', { class: 'muted small', text: 'Empty. Domains land here automatically when a reply says "not interested", "unsubscribe" and similar.' }));
  }
  fill().catch((e2) => list.replaceChildren(el('p', { class: 'muted', text: e2.message })));
  return section('suppression', 'Do not contact', 'Nothing is ever drafted to these domains.', form, err, list);
}

async function render() {
  const nav = el('nav', { class: 'settings-nav', 'aria-label': 'Settings sections' }, SECTIONS.map(([id, t]) => el('a', { href: `#${id}`, text: t })));
  main.replaceChildren(
    el('div', { class: 'page-head' }, el('div', {}, el('h1', { text: 'Settings' }))),
    el('div', { class: 'settings-layout' }, nav,
      el('div', {}, gmailSection(), scheduleSection(), researchSection(), alertsSection(), targetsSection(), modelsSection(), resumeSection(), await suppressionSection())));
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
