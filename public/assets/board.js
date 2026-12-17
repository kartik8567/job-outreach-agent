const { api, el, pill, flash, busy, fmtDate, usd, inr, renderStatus } = App;

function card(c, costs) {
  const tags = [];
  if (c.stage === 'no_contact') tags.push(pill('No public contact', 'bad'));
  if (c.stage === 'domain_unverified') tags.push(pill('Website unknown', 'bad'));
  if (c.needs_review && c.email_status === 'ready') tags.push(pill('Needs review', 'warn'));
  if (c.stage === 'interview') tags.push(pill('Interview', 'ok'));
  if (c.stage === 'rejected') tags.push(pill('Rejected', 'bad'));
  if (c.stage === 'replied') tags.push(pill('Replied', 'ok'));
  if (c.followup_status) tags.push(pill(`Follow-up ${c.followup_status}`));
  if (c.last_error) tags.push(pill(`Error x${c.attempts}`, 'bad'));
  const cost = costs.byCompany?.[c.id];
  if (cost) tags.push(pill(`${usd(cost)} / ${inr(cost, costs.usd_to_inr)}`));
  return el('a', { class: 'item', href: `/company/${c.id}`, title: c.last_error || '' },
    el('div', { class: 't', text: c.name }),
    el('div', { class: 's', text: c.job_title || c.domain }),
    c.contact_email ? el('div', { class: 's', text: c.contact_email }) : null,
    c.sent_at ? el('div', { class: 's', text: `Sent ${fmtDate(c.sent_at)}` }) : null,
    tags.length ? el('div', { class: 'tags' }, tags) : null);
}

async function load() {
  const data = await api('GET', '/api/board');
  renderStatus(data.mode, data.gmail);
  document.getElementById('limit').value = data.settings.dailyLimit;
  const total = data.columns.reduce((a, c) => a + c.items.length, 0);
  const today = data.costs.today;
  document.getElementById('stats').replaceChildren(
    el('div', { class: 'stat' }, el('b', { text: total }), el('span', { text: 'companies in pipeline' })),
    el('div', { class: 'stat' }, el('b', { text: `${data.settings.dailyLimit} / day` }), el('span', { text: `daily run at ${data.settings.scheduleTime} IST` })),
    el('div', { class: 'stat' }, el('b', { text: today ? `${usd(today.usd)} (${inr(today.usd, data.costs.usd_to_inr)})` : '$0' }), el('span', { text: `spent ${today ? today.day : 'today'}${today ? `, ${today.searches} searches` : ''}` })),
    el('div', { class: 'stat' }, el('b', { text: `${usd(data.costs.avg_per_company_usd)} (${inr(data.costs.avg_per_company_usd, data.costs.usd_to_inr)})` }), el('span', { text: 'average per company' })),
    el('div', { class: 'stat' }, el('b', { text: usd(data.costs.total_usd) }), el('span', { text: data.mode === 'mock' ? 'total (simulated)' : 'total spend' })),
  );
  document.getElementById('board').replaceChildren(...data.columns.map((col) => el('section', { class: 'col' },
    el('h3', {}, col.title, el('span', { text: col.items.length })),
    col.items.map((c) => card(c, data.costs)))));
  document.getElementById('skippedCount').textContent = data.skipped.length;
  document.getElementById('skipped').replaceChildren(...data.skipped.map((c) => el('li', {},
    el('a', { href: `/company/${c.id}`, text: c.name }), ` ${c.domain || '(website unknown)'} `, pill(c.stage, c.stage === 'suppressed' ? 'bad' : ''))));
  document.getElementById('jobs').replaceChildren(...data.jobs.map((j) => el('tr', {},
    el('td', { text: j.id }), el('td', { text: j.type }), el('td', { text: j.status }),
    el('td', { text: fmtDate(j.finished_at || j.created_at) }), el('td', { text: j.last_error || '' }))));
}

async function run(btn, type) {
  await busy(btn, async () => {
    const limit = Number(document.getElementById('limit').value);
    const r = await api('POST', '/api/run', { type, limit: type === 'pipeline' ? limit : undefined });
    flash(r.job ? `Queued job #${r.job}. The worker picks it up within a few seconds.` : 'Already queued.');
  });
}

document.getElementById('run').addEventListener('click', (e) => run(e.target, 'pipeline'));
document.getElementById('discover').addEventListener('click', (e) => run(e.target, 'discover'));
document.getElementById('sync').addEventListener('click', (e) => run(e.target, 'sync_gmail'));
document.getElementById('addToggle').addEventListener('click', () => { const f = document.getElementById('addForm'); f.hidden = !f.hidden; });
document.getElementById('addForm').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const f = ev.target;
  await busy(f.querySelector('button'), async () => {
    const r = await api('POST', '/api/companies', {
      name: f.name.value, website: f.website.value, jobUrl: f.jobUrl.value || undefined, jobTitle: f.jobTitle.value || undefined, process: f.process.checked,
    });
    flash(r.created ? 'Added. Research starts in a moment.' : 'That company was already in the pipeline.');
    f.reset();
    f.hidden = true;
    await load();
  });
});

load().catch((e) => flash(e.message, true));
setInterval(() => load().catch(() => {}), 15000);
