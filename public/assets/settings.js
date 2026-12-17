const { api, el, extLink, pill, flash, busy, usd, inr, renderStatus } = App;
let data = null;

function renderGmail() {
  const g = data.gmail;
  const box = document.getElementById('gmail');
  const parts = [];
  if (data.mode === 'mock') {
    parts.push(el('p', {}, pill('Mock Gmail', 'warn'), ' Drafts go to a fake mailbox in the database. Add your keys and set MOCK_MODE=0 to use real Gmail.'));
  } else if (g.connected) {
    parts.push(el('p', {}, pill(`Connected: ${g.email}`, 'ok'), ' Scopes: gmail.compose (create drafts) and gmail.readonly (see sent mail and replies). This app never sends email.'));
    parts.push(el('button', { class: 'danger', text: 'Disconnect Gmail', onclick: (e) => busy(e.target, async () => { await api('POST', '/api/gmail/disconnect'); flash('Disconnected.'); await load(); }) }));
  } else if (!data.gmailConfigured) {
    parts.push(el('p', {}, pill('Not set up', 'warn'), ' Set GOOGLE_OAUTH_CLIENT_ID, GOOGLE_OAUTH_CLIENT_SECRET and TOKEN_ENC_KEY in .env, then restart. Step-by-step guide: docs/GMAIL_SETUP.md.'));
  } else {
    parts.push(el('p', {}, pill('Not connected', 'warn'), ` Sign in with ${data.fromEmail}. Until then, "Create Gmail draft" downloads a .eml file.`));
    parts.push(el('a', { href: '/oauth/google/start' }, el('button', { class: 'primary', text: 'Connect Gmail' })));
  }
  parts.push(el('p', { class: 'muted', text: `Resume attached to every draft: ${data.resumePdfPath}` }));
  box.replaceChildren(...parts);
}

function fillForm() {
  const s = data.settings;
  const f = document.getElementById('settingsForm');
  f.dailyLimit.value = s.dailyLimit;
  f.scheduleTime.value = s.scheduleTime;
  f.followupDays.value = s.followupDays;
  f.targetRoles.value = s.targetRoles.join('\n');
  f.locations.value = s.locations.join('\n');
  for (const k of ['discover', 'research', 'writer', 'checker']) f[`m_${k}`].value = s.models[k];
  document.getElementById('presets').replaceChildren(
    el('span', { class: 'muted', text: 'Presets:' }),
    ...Object.entries(data.presets).map(([name, models]) => el('button', {
      type: 'button',
      text: name === 'all-haiku' ? 'All Haiku 5.5 (default, cheapest)' : 'Sonnet 5.5 for writing + checking',
      onclick: () => { for (const k of Object.keys(models)) f[`m_${k}`].value = models[k]; flash('Preset filled in. Press Save to keep it.'); },
    })),
  );
  const h = data.prices['claude-haiku-5-5'];
  const so = data.prices['claude-sonnet-5-5'];
  document.getElementById('priceNote').textContent = `Prices per million tokens: Haiku 5.5 $${h.input} in / $${h.output} out (prompts under 100k tokens); Sonnet 5.5 $${so.input} / $${so.output}. Web search $${(data.webSearchUsd * 1000).toFixed(0)} per 1,000; up to ${data.limits.maxSearchesPerCompany} searches per company. Web fetch has no per-call fee.`;
}

async function renderCosts() {
  const c = await api('GET', '/api/costs');
  document.getElementById('costs').replaceChildren(
    el('p', { class: 'muted', text: `Numbers are ${c.mode}. Total ${usd(c.total_usd)} (${inr(c.total_usd, c.usd_to_inr)}); average ${usd(c.avg_per_company_usd)} (${inr(c.avg_per_company_usd, c.usd_to_inr)}) per company. INR at ${c.usd_to_inr}/USD.` }),
    el('table', { class: 'cost' },
      el('thead', {}, el('tr', {}, ...['Day', 'USD', 'INR', 'Searches', 'Input tokens', 'Output tokens'].map((t) => el('th', { text: t })))),
      el('tbody', {}, c.days.map((d) => el('tr', {},
        el('td', { text: d.day }), el('td', { text: usd(d.usd) }), el('td', { text: inr(d.usd, c.usd_to_inr) }),
        el('td', { text: d.searches }), el('td', { text: d.input_tokens.toLocaleString('en-IN') }), el('td', { text: d.output_tokens.toLocaleString('en-IN') }))))),
  );
}

async function renderSupp() {
  const { items } = await api('GET', '/api/suppression');
  document.getElementById('supp').replaceChildren(...items.map((s) => el('li', {},
    el('b', { text: s.domain }), el('span', { class: 'muted', text: ` ${s.reason} ` }),
    el('button', { class: 'link', text: 'Remove', onclick: (e) => busy(e.target, async () => { await api('DELETE', `/api/suppression/${encodeURIComponent(s.domain)}`); await renderSupp(); }) }))));
}

async function load() {
  data = await api('GET', '/api/settings');
  renderStatus(data.mode, data.gmail);
  renderGmail();
  fillForm();
  await renderCosts();
  await renderSupp();
}

document.getElementById('settingsForm').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const f = ev.target;
  await busy(f.querySelector('button[type=submit]'), async () => {
    await api('PUT', '/api/settings', {
      dailyLimit: Number(f.dailyLimit.value), scheduleTime: f.scheduleTime.value, followupDays: Number(f.followupDays.value),
      targetRoles: f.targetRoles.value, locations: f.locations.value,
      models: { discover: f.m_discover.value, research: f.m_research.value, writer: f.m_writer.value, checker: f.m_checker.value },
    });
    flash('Settings saved. The worker uses them from its next run.');
    await load();
  });
});
document.getElementById('suppForm').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const f = ev.target;
  await busy(f.querySelector('button'), async () => { await api('POST', '/api/suppression', { domain: f.domain.value, reason: f.reason.value || undefined }); f.reset(); await renderSupp(); });
});

const q = new URLSearchParams(location.search);
if (q.get('gmail') === 'connected') setTimeout(() => flash('Gmail connected. New drafts will appear in your Gmail Drafts folder.'), 300);
load().catch((e) => flash(e.message, true));
void extLink;
