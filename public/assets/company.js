const { api, el, extLink, pill, flash, busy, fmtDate, usd, inr, renderStatus } = App;
const companyId = Number(location.pathname.split('/').pop());
let state = null;

const STAGE_LABEL = {
  found: 'Found', domain_unverified: 'Website not verified', researched: 'Researched', contact_found: 'Contact found', no_contact: 'No public contact', email_ready: 'Email ready',
  drafted: 'Draft in Gmail', sent: 'Sent', replied: 'Replied', interview: 'Interview', rejected: 'Rejected', skipped: 'Skipped', suppressed: 'Suppressed',
};

function fact(text, url, extra) {
  return el('p', { class: 'fact' }, text, extra ? el('span', { class: 'muted', text: ` (${extra})` }) : null,
    url ? el('span', { class: 'src' }, '[', extLink(url, new URL(url).hostname.replace(/^www\./, '')), ']') : null);
}

function renderHead() {
  const c = state.company;
  document.title = `${c.name} - Job Outreach`;
  document.getElementById('name').textContent = c.name;
  document.getElementById('meta').replaceChildren(
    pill(STAGE_LABEL[c.stage] || c.stage, ['no_contact', 'suppressed', 'rejected'].includes(c.stage) ? 'bad' : ''), ' ',
    c.domain ? extLink(c.website, c.domain) : el('span', { class: 'muted', text: 'company website unknown' }), ' ',
    c.linkedin_url ? extLink(c.linkedin_url, 'LinkedIn') : null, ' ',
    c.github_url ? extLink(c.github_url, 'GitHub') : null, ' ',
    `Source: ${c.source}. Cost so far: ${usd(state.cost_usd)} (${inr(state.cost_usd, state.usd_to_inr)})`,
    c.last_error ? el('div', { class: 'error', text: `Last error: ${c.last_error}` }) : null,
  );
  const acts = [];
  if (c.stage === 'domain_unverified') {
    // Found through a job aggregator: research starts only once the company's own website is known.
    const input = el('input', { type: 'url', placeholder: 'https://company.com (their own site, not a job board)', size: 40 });
    acts.push(el('span', {}, input, ' ', el('button', { class: 'primary', text: 'Set website', onclick: async (e) => {
      await busy(e.target, async () => {
        const r = await api('POST', `/api/companies/${companyId}/website`, { website: input.value });
        if (r.merged) location.href = `/company/${r.id}`; else { flash('Website set. Research can start now.'); await load(); }
      });
    } })));
  }
  if (['found', 'researched', 'contact_found'].includes(c.stage)) acts.push(el('button', { class: 'primary', text: c.stage === 'found' ? 'Research now' : 'Continue pipeline', onclick: (e) => action(e.target, 'POST', `/api/companies/${companyId}/process`, null, 'Queued. Refresh in a few seconds.') }));
  if (['skipped'].includes(c.stage)) acts.push(el('button', { text: 'Un-skip', onclick: (e) => action(e.target, 'POST', `/api/companies/${companyId}/unskip`) }));
  else if (c.stage !== 'suppressed') acts.push(el('button', { text: 'Skip company', onclick: (e) => action(e.target, 'POST', `/api/companies/${companyId}/skip`) }));
  if (['sent', 'replied', 'drafted', 'rejected'].includes(c.stage)) acts.push(el('button', { text: 'Mark interview', onclick: (e) => action(e.target, 'POST', `/api/companies/${companyId}/outcome`, { outcome: 'interview' }) }));
  if (['sent', 'replied', 'drafted', 'interview'].includes(c.stage)) acts.push(el('button', { class: 'danger', text: 'Mark rejected', onclick: (e) => action(e.target, 'POST', `/api/companies/${companyId}/outcome`, { outcome: 'rejected' }) }));
  document.getElementById('headActions').replaceChildren(...acts);
}

function renderJobs() {
  const box = document.getElementById('jobs');
  if (!state.jobPosts.length) return box.replaceChildren(el('p', { class: 'muted', text: 'No job post: added manually or found without a specific opening.' }));
  box.replaceChildren(...state.jobPosts.map((j) => el('div', { class: 'fact' },
    extLink(j.url, j.title), el('span', { class: 'muted', text: ` ${j.location || ''} via ${j.source}` }),
    j.match_reason ? el('div', { class: 's muted', text: `Why it matches: ${j.match_reason}` }) : null)));
}

function renderBrief() {
  const r = state.research;
  const box = document.getElementById('brief');
  if (!r) return;
  const b = r.brief;
  box.replaceChildren(el('div', { class: 'brief' },
    el('h3', { text: 'What they build' }), b.what_they_build ? fact(b.what_they_build.text, b.what_they_build.source_url) : el('p', { class: 'muted', text: 'No sourced fact.' }),
    el('h3', { text: 'Who for' }), b.who_for ? fact(b.who_for.text, b.who_for.source_url) : el('p', { class: 'muted', text: 'No sourced fact.' }),
    el('h3', { text: 'Recent' }), b.recent.length ? b.recent.map((x) => fact(x.text, x.source_url, x.date)) : el('p', { class: 'muted', text: 'Nothing recent with a source.' }),
    el('h3', { text: 'Tech stack' }), b.tech_stack.length ? el('p', {}, ...b.tech_stack.flatMap((t) => [extLink(t.source_url, t.name), ' '])) : el('p', { class: 'muted', text: 'Unknown.' }),
    el('h3', { text: 'Hooks to Kartik\'s work' }), b.hooks.length ? b.hooks.map((h) => fact(h.hook, h.source_url, h.resume_item_id)) : el('p', { class: 'muted', text: 'None.' }),
    b.people?.length ? [el('h3', { text: 'People (public)' }), b.people.map((p) => fact(`${p.name}, ${p.role}`, p.source_url))] : null,
    el('p', { class: 'muted', text: `Model ${r.model}, updated ${fmtDate(r.updated_at)}. ${r.dropped.length} unsourced fact(s) were thrown away.` }),
    r.dropped.length ? el('details', {}, el('summary', { text: 'Thrown-away facts' }), el('ul', {}, r.dropped.map((d) => el('li', { text: `${d.section}: ${d.text || d.hook || d.email || d.name || ''} (${d.why})` })))) : null,
  ));
}

function renderContact() {
  const box = document.getElementById('contact');
  const c = state.company;
  if (!state.contacts.length) {
    box.replaceChildren(el('p', { text: c.stage === 'no_contact' ? 'No public hiring address was found, so no email will be written. Apply on the careers page instead:' : 'Not searched yet.' }),
      c.careers_url ? el('p', {}, extLink(c.careers_url, c.careers_url)) : null);
    return;
  }
  box.replaceChildren(el('ul', { class: 'plain' }, state.contacts.map((k) => el('li', {},
    k.is_primary ? pill('Writing to', 'ok') : null, ' ', el('b', { text: k.email }), k.name ? ` (${k.name})` : '', ` ${k.role || ''} `,
    el('div', { class: 's muted' }, k.source_kind === 'seen_in_search'
      ? 'Seen in a public search result (not on their own site). Check it before sending: '
      : `Found on ${k.source_kind.replace(/_/g, ' ')}: `, extLink(k.source_url))))));
}

function renderEmail() {
  const e = state.emails.find((x) => x.kind === 'initial');
  const box = document.getElementById('email');
  if (!e) {
    const canWrite = ['contact_found'].includes(state.company.stage);
    return box.replaceChildren(el('p', { class: 'muted', text: 'No email yet.' }),
      canWrite ? el('button', { class: 'primary', text: 'Write email', onclick: (ev) => action(ev.target, 'POST', `/api/companies/${companyId}/regenerate`) }) : null);
  }
  const editable = e.status === 'ready';
  const subject = el('input', { value: e.subject, 'aria-label': 'Subject' });
  subject.value = e.subject;
  const body = el('textarea', { class: 'email-body', 'aria-label': 'Body' });
  body.value = e.body;
  if (!editable) { subject.readOnly = true; body.readOnly = true; }
  const statusLine = [
    pill(e.status === 'ready' ? 'Ready' : e.status === 'drafted' ? 'Draft in Gmail' : e.status, e.status === 'replied' ? 'ok' : ''),
    e.needs_review ? pill('Needs your review before drafting', 'warn') : pill('Passed checks', 'ok'),
    ` To ${e.to_email}. ${e.rules?.words ?? ''} words. v${e.version}, ${e.model}.`,
    e.drafted_at ? ` Drafted ${fmtDate(e.drafted_at)}.` : '', e.sent_at ? ` Sent ${fmtDate(e.sent_at)}.` : '', e.replied_at ? ` Replied ${fmtDate(e.replied_at)}.` : '',
  ];
  const buttons = [];
  if (editable) {
    buttons.push(el('button', { text: 'Save edits', onclick: (ev) => action(ev.target, 'PUT', `/api/emails/${e.id}`, { subject: subject.value, body: body.value }, 'Saved and re-checked.') }));
    buttons.push(el('button', { text: 'Regenerate email', onclick: (ev) => action(ev.target, 'POST', `/api/companies/${companyId}/regenerate`, null, 'New version written and checked.') }));
    buttons.push(el('button', { class: 'primary', text: 'Create Gmail draft', onclick: (ev) => createDraft(ev.target, e) }));
  }
  buttons.push(el('a', { href: `/api/emails/${e.id}/eml`, text: 'Download .eml' }));
  if (state.mode === 'mock' && e.status === 'drafted') {
    buttons.push(el('button', { text: 'Simulate: I pressed Send (7 days ago)', onclick: (ev) => action(ev.target, 'POST', `/api/mock/emails/${e.id}/simulate-send`, { daysAgo: 7 }, 'Simulated. Sync runs in a few seconds.') }));
  }
  if (state.mode === 'mock' && e.status === 'sent') {
    buttons.push(el('button', { text: 'Simulate: they replied "no openings"', onclick: (ev) => action(ev.target, 'POST', `/api/mock/emails/${e.id}/simulate-reply`, { text: 'Thanks for reaching out, but we have no openings right now.' }, 'Simulated. Sync runs in a few seconds.') }));
  }
  box.replaceChildren(el('div', { class: 'stack' },
    el('div', {}, ...statusLine),
    el('label', {}, 'Subject', subject), el('label', {}, 'Body (plain text; the resume PDF is attached to the draft)', body),
    el('div', { class: 'row' }, buttons),
    e.reply_snippet ? el('div', { class: 'card' }, el('b', { text: 'Their reply: ' }), e.reply_snippet) : null,
  ));
}

async function createDraft(btn, e) {
  await busy(btn, async () => {
    if (e.needs_review && !confirm('The checker flagged this email. Create the draft anyway?')) return;
    const r = await api('POST', `/api/emails/${e.id}/draft`);
    if (r.fallback === 'eml') {
      flash('Gmail is not connected, so here is a .eml file instead. Open it in your mail app.');
      location.href = r.url;
      return;
    }
    flash('Draft created in Gmail with your resume attached. Read it there and press Send yourself.');
    await load();
  });
}

function renderChecker() {
  const e = state.emails.find((x) => x.kind === 'initial');
  const box = document.getElementById('checker');
  if (!e) return;
  const ch = e.checker || {};
  const rules = e.rules || { issues: [] };
  box.replaceChildren(
    el('p', {}, ch.passed ? pill('Every claim is backed', 'ok') : pill('Problems found', 'bad'), ' ',
      rules.passed ? pill('Writing rules OK', 'ok') : pill('Writing rules failed', 'bad'),
      el('span', { class: 'muted', text: ` ${ch.attempts ? `${ch.attempts} attempt(s). ` : ''}${ch.model ? `Checker: ${ch.model}. ` : ''}${ch.edited_by_user ? 'Edited by you after checking. ' : ''}` })),
    [...(rules.issues || []), ...(ch.issues || [])].length
      ? el('ul', {}, [...(rules.issues || []), ...(ch.issues || [])].map((i) => el('li', { class: 'error', text: `${i.rule}: ${i.detail}` })))
      : null,
    el('details', { open: !ch.passed }, el('summary', { text: `Claims (${(ch.claims || []).length})` }),
      el('ul', { class: 'claims' }, (ch.claims || []).map((c) => el('li', {},
        pill(c.verified ? 'verified' : 'unsupported', c.verified ? 'ok' : 'bad'), ' ', pill(c.about), ' ', c.claim,
        c.source_url ? el('span', { class: 'src' }, ' [', extLink(c.source_url, 'source'), ']') : null,
        c.evidence ? el('div', { class: 's muted', text: `Resume: "${c.evidence}"` }) : null,
        c.why ? el('div', { class: 's error', text: c.why }) : null)))),
  );
}

function renderFollowup() {
  const f = state.emails.find((x) => x.kind === 'followup');
  const box = document.getElementById('followupBox');
  box.hidden = !f;
  if (!f) return;
  const body = el('textarea', { class: 'email-body', readonly: true });
  body.value = f.body;
  body.style.minHeight = '180px';
  document.getElementById('followup').replaceChildren(
    el('p', {}, pill(f.status === 'drafted' ? 'Draft in Gmail (same thread)' : f.status), ` ${f.subject}`), body,
    el('div', { class: 'row' }, el('a', { href: `/api/emails/${f.id}/eml`, text: 'Download .eml' })),
  );
}

function renderEvents() {
  document.getElementById('events').replaceChildren(...state.events.map((ev) => el('li', {},
    el('time', { text: fmtDate(ev.created_at) }), el('b', { text: ev.kind }), ' ',
    el('span', { class: 'muted', text: Object.entries(ev.detail || {}).map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`).join(', ').slice(0, 220) }))));
}

async function action(btn, method, url, body, okMsg) {
  await busy(btn, async () => {
    await api(method, url, body);
    flash(okMsg || 'Done.');
    await load();
  });
}

async function load() {
  state = await api('GET', `/api/companies/${companyId}`);
  renderStatus(state.mode, state.gmail);
  renderHead(); renderJobs(); renderBrief(); renderContact(); renderEmail(); renderChecker(); renderFollowup(); renderEvents();
}

document.getElementById('contactForm').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const f = ev.target;
  await action(f.querySelector('button'), 'POST', `/api/companies/${companyId}/contact`, { email: f.email.value, name: f.name.value || null, source_url: f.source_url.value }, 'Contact saved.');
  f.reset();
});

load().catch((e) => flash(e.message, true));
