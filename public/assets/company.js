// Review screen for one company: email editor with live rule checks, why this company, the tailored resume, history.
import { el, icon, api, header, modeChips, statusPill, trackPill, badge, toast, act, confirmDialog, formDialog, withBusy, disable, skeleton, emptyState, extLink, hostOf, usd, inr, fmtDate, rel, pollUntil, debounce, revealOnce, fixControls, freeFixMessage, categoryBadge, STALE_DRAFT_TEXT } from './app.js?v=20261219c';
import { checkRules, BODY_MIN_WORDS, BODY_MAX_WORDS } from './rules.js?v=20261219c';

const chips = header('home');
const main = document.getElementById('main');
const companyId = Number(location.pathname.split('/').pop());
let D = null; // company payload
let S = null; // status
let dirty = false;
let editor = null; // { subject, body, refresh() }

const SOURCE_WORDS = {
  careers_page: ['Published on their careers page', 3], contact_page: ['Published on their contact page', 3], about_page: ['Published on their about page', 3],
  job_post: ['Named in the job post', 3], web_page: ['Published on their website', 3], added_by_kartik: ['Added by you', 3],
  seen_in_search: ['Seen in a search result, not on their site', 2],
  founder_github: ['Public email on their own GitHub profile', 3], founder_readme: ['Written in their GitHub profile README', 3],
  founder_site: ['Published on their personal site', 3], company_site: ['Published on the company site', 3],
};
const CONTACT_TYPE = { founder: 'Founder / CEO / CTO, their own address', company: 'Company inbox', person: 'A named person, their own address' };

const card = (attrs, title, actions, ...body) => el('section', { class: 'card', ...attrs },
  el('div', { class: 'card-header flex-wrap gap-2' }, title, actions ? el('div', { class: 'card-actions ms-auto d-flex flex-wrap align-items-center gap-2' }, actions) : null),
  ...body);
const cardTitle = (text, id) => el('h2', { class: 'card-title', id: id || null, text });
const twoCols = (left, right) => el('div', { class: 'row g-3 align-items-start' }, el('div', { class: 'col-lg-7' }, left), right ? el('div', { class: 'col-lg-5' }, right) : null);

function skeletonPage() {
  main.replaceChildren(
    el('div', { class: 'skel line', style: 'width:160px' }),
    el('div', { class: 'skel line', style: 'width:300px;height:28px;margin:8px 0 24px' }),
    twoCols(
      el('div', { class: 'card card-body' }, skeleton('line', 3), el('div', { class: 'skel block', style: 'height:280px' })),
      el('div', { class: 'card card-body' }, skeleton('line', 6))));
}

// ---------- header + queue navigation
function queue() {
  try { return JSON.parse(sessionStorage.getItem('reviewQueue') || '[]'); } catch { return []; }
}
function queueNav() {
  const q = queue();
  const i = q.indexOf(companyId);
  if (i < 0 || q.length < 2) return null;
  const go = (j) => { if (q[j]) location.href = `/company/${q[j]}`; };
  const prev = el('button', { class: 'btn btn-icon', type: 'button', 'aria-label': 'Previous in review queue (K)', title: 'Previous (K)', onclick: () => go(i - 1) }, icon('chevronL'));
  const next = el('button', { class: 'btn btn-icon', type: 'button', 'aria-label': 'Next in review queue (J)', title: 'Next (J)', onclick: () => go(i + 1) }, icon('chevronR'));
  if (i === 0) disable(prev, 'This is the first one in the queue');
  if (i === q.length - 1) disable(next, 'This is the last one in the queue');
  return el('div', { class: 'qnav' }, prev, el('span', { text: `${i + 1} of ${q.length} to review` }), next, el('span', { class: 'visually-hidden', text: 'Keys: J next, K previous, E edit, D draft. Send has no shortcut.' }));
}

function head() {
  const c = D.company;
  const post = D.jobPosts[0];
  const qn = queueNav();
  return el('div', { class: 'page-header d-print-none' },
    el('nav', { 'aria-label': 'Breadcrumb' }, el('ol', { class: 'breadcrumb mb-2' },
      el('li', { class: 'breadcrumb-item' }, el('a', { href: '/' }, 'Today')),
      el('li', { class: 'breadcrumb-item active', 'aria-current': 'page', title: c.name, text: c.name }))),
    el('div', { class: 'row g-3 align-items-start' },
      el('div', { class: 'col min-w-0' },
        el('h1', { class: 'page-title', text: c.name }),
        el('div', { class: 'review-meta' },
          statusPill(S.status, { large: true }),
          initialEmail() && D.categories?.[initialEmail().id]?.label !== S.status.label ? categoryOf(initialEmail()) : null,
          c.website ? el('span', { class: 'd-inline-flex align-items-center gap-1' }, icon('globe', 'icon icon-sm'), extLink(c.website, hostOf(c.website))) : el('span', { text: 'No website yet' }),
          post ? el('span', { class: 'd-inline-flex align-items-center gap-1' }, icon('briefcase', 'icon icon-sm'), post.title + (post.location ? `, ${post.location}` : '')) : null,
          el('span', { class: 'd-inline-flex align-items-center gap-1', title: 'API spend on this company' }, icon('wallet', 'icon icon-sm'), `${usd(D.cost_usd)} (${inr(D.cost_usd, D.usd_to_inr)})`))),
      qn ? el('div', { class: 'col-12 col-md-auto' }, qn) : null));
}

const fmtDay = (d) => new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
// The email's one category (same names and colours as the Emails page).
function categoryOf(email) {
  const c = D.categories?.[email.id];
  return c ? categoryBadge(c.tab, { title: c.reason || '' }) : null;
}

// ---------- banners: what is going on and what to do (Tabler alerts)
const ALERT_TONE = { info: 'info', bad: 'danger', warn: 'warning', good: 'success' };
function banner(tone, iconName, title, text, ...actions) {
  const acts = actions.filter(Boolean);
  const extra = acts.filter((a) => !a.matches?.('.btn'));
  const btns = acts.filter((a) => a.matches?.('.btn'));
  return el('div', { class: `alert alert-${ALERT_TONE[tone]}`, role: tone === 'bad' ? 'alert' : 'status' }, icon(iconName, 'icon alert-icon'),
    el('h4', { class: 'alert-heading', text: title }), text ? el('div', { class: 'alert-description', text }) : null,
    ...extra, btns.length ? el('div', { class: 'btn-list' }, btns) : null);
}

const STEPS = [['found', 'Find'], ['researched', 'Research'], ['contact_found', 'Contact'], ['email_ready', 'Write']];
function steps() {
  const order = STEPS.map((s) => s[0]);
  const at = order.indexOf(D.company.stage);
  return el('ul', { class: 'steps steps-blue', 'aria-label': 'Progress' }, STEPS.map(([, label], i) =>
    el('li', { class: `step-item${i === at + 1 ? ' active' : ''}`, 'aria-current': i === at + 1 ? 'step' : null, text: label })));
}

function banners() {
  const k = S.status.key;
  const out = [];
  // Already emailed: this company's own sent email, or the same company under another name, domain or address.
  const c = D.contacted;
  if (c) {
    const mine = c.company_id === D.company.id;
    const when = c.sent_at ? fmtDay(c.sent_at) : null;
    const state = c.state === 'queued' ? `Queued${c.scheduled_at ? ` for ${fmtDate(c.scheduled_at)}` : ''}` : c.state === 'sending' ? 'Sending now' : (D.categories?.[c.email_id]?.label || 'Sent');
    out.push(banner(mine ? 'good' : 'warn', mine ? 'send' : 'alert',
      mine ? `${c.state === 'queued' ? 'Queued' : 'Emailed'}${when ? ` on ${when}` : ''} to ${c.to_email} · ${state}`
        : `Already emailed ${c.company}${when ? ` on ${when}` : ''} (to ${c.to_email}) · ${state}`,
      mine ? 'This company is out of every to-do list. Only the planned follow-up, in the same thread, can be sent to it.'
        : `This looks like the same company (${c.why}). Sending to it again is blocked.`,
      mine ? null : el('a', { class: 'btn btn-sm btn-primary', href: `/company/${c.company_id}` }, 'Open that email')));
  }
  if (D.sendStatus?.paused && !c && !['sent', 'replied', 'interview', 'rejected', 'skipped', 'suppressed'].includes(D.company.stage)) {
    out.push(banner('bad', 'alert', 'Sending is paused', `${D.sendStatus.paused.reason || 'A bounce was detected'}. Nothing is sent until you resume it in Settings.`,
      el('a', { class: 'btn btn-sm', href: '/settings#sending' }, 'Open Settings')));
  }
  if (k === 'working') out.push(banner('info', 'clock', `${S.status.label}...`, 'This takes about a minute. The page updates by itself.', steps()));
  if (k === 'error') {
    out.push(banner('bad', 'alert', 'This company hit a problem', S.status.detail || 'Something went wrong.',
      el('button', { type: 'button', class: initialEmail() ? 'btn btn-sm' : 'btn btn-sm btn-primary', onclick: (e) => retry(e.currentTarget) }, icon('refresh'), 'Retry')));
  }
  if (k === 'needs_website') out.push(websiteForm());
  if (k === 'check') out.push(banner('warn', 'eye', 'Needs your check before sending', S.status.detail || 'Read the email and the fact check carefully.'));
  if (k === 'no_contact') {
    out.push(banner('info', 'info', 'No public email address was found',
      'The system never guesses addresses. Apply on their careers page, or add an address you found published on a public page.',
      D.company.careers_url ? el('a', { class: 'btn btn-sm btn-primary', href: D.company.careers_url, target: '_blank', rel: 'noopener noreferrer' }, icon('external'), 'Careers page') : null,
      el('button', { type: 'button', class: 'btn btn-sm', onclick: editContact }, icon('plus'), 'Add contact')));
  }
  if (k === 'queued') out.push(banner('info', 'clock', 'Waiting to be checked', 'The next run checks if it fits you and researches it, or start it now.',
    el('button', { type: 'button', class: 'btn btn-sm btn-primary', onclick: (e) => retry(e.currentTarget, 'Research started') }, icon('play'), 'Research now')));
  if (k === 'skipped') {
    const auto = D.company.icp?.skipped_by_icp;
    const last = D.events.find((e) => e.kind === 'stage' && e.detail?.stage === 'skipped');
    const by = last?.detail?.by;
    if (!auto && by && by !== 'kartik') {
      out.push(banner('info', 'skip', by === 'duplicate check' ? 'Already emailed: left alone' : 'Not a fit', last.detail.reason || null,
        el('button', { type: 'button', class: 'btn btn-sm', onclick: (e) => unskip(e.currentTarget) }, 'Undo skip')));
      return out;
    }
    out.push(auto
      ? banner('info', 'skip', 'Not a fit', `${D.company.icp.skip_reason || 'Below your fit score'}. If you think it is worth writing to, press "It is a fit": the fit check will not drop it again.`,
        el('button', { type: 'button', class: 'btn btn-sm', onclick: (e) => unskip(e.currentTarget) }, 'It is a fit'))
      : banner('info', 'skip', 'You marked this company as not a fit', null, el('button', { type: 'button', class: 'btn btn-sm', onclick: (e) => unskip(e.currentTarget) }, 'Undo')));
  }
  if (k === 'suppressed') out.push(banner('info', 'ban', 'On the do-not-contact list', 'Nothing will ever be drafted to this domain. Remove it in Settings if that was a mistake.'));
  return out;
}

function websiteForm() {
  const tried = D.company.icp?.website?.tried || [];
  const cands = D.company.icp?.website?.candidates || [];
  const searched = !!D.company.icp?.website?.searched || tried.some((t) => /web search(?! off)/i.test(t) && !/off/.test(t));
  async function useWebsite(btn, url) {
    const out = await act(btn, 'Saving', async () => { await api('POST', `/api/companies/${companyId}/website`, { website: url }); return api('POST', `/api/companies/${companyId}/process`); }, { ok: 'Website saved. Research has started.', fail: 'Could not save' });
    if (out) { await load(); watch(); }
  }
  const input = el('input', { class: 'form-control', type: 'url', name: 'website', placeholder: 'https://company.com', required: true, 'aria-describedby': 'web-err', 'aria-label': 'Company website' });
  const err = el('div', { class: 'field-error', id: 'web-err', 'aria-live': 'polite' });
  const form = el('form', { class: 'input-group', novalidate: true }, input, el('button', { type: 'submit', class: 'btn btn-primary' }, 'Save and research'));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    err.textContent = '';
    input.removeAttribute('aria-invalid');
    if (!input.value.trim()) { err.textContent = 'Enter the company website'; input.setAttribute('aria-invalid', 'true'); input.focus(); return; }
    await withBusy(form.querySelector('button'), 'Saving', async () => {
      try {
        await api('POST', `/api/companies/${companyId}/website`, { website: input.value.trim() });
        await api('POST', `/api/companies/${companyId}/process`);
        toast('Website saved. Research has started.');
        await load();
        watch();
      } catch (ex) { err.textContent = ex.message; input.setAttribute('aria-invalid', 'true'); input.focus(); }
    });
  });
  return el('div', { class: 'alert alert-warning', role: 'status' }, icon('globe', 'icon alert-icon'),
    el('h4', { class: 'alert-heading', text: 'Set the company\'s own website' }),
    el('div', { class: 'alert-description', text: `${S.status.detail} Nothing is researched until it has a website.` }),
    tried.length ? el('div', { class: 'small text-secondary mt-1', text: `Already checked: ${tried.join('; ')}.` }) : null,
    cands.length ? el('div', { class: 'mt-2' }, el('div', { class: 'small fw-medium mb-1', text: 'Best guesses (one click to use):' }),
      el('div', { class: 'btn-list' }, cands.map((c) => el('button', { type: 'button', class: 'btn btn-sm', title: `${c.title || ''} (${c.why})`, onclick: (e) => useWebsite(e.currentTarget, c.url) },
        icon('globe'), `Use ${hostOf(c.url)}`)))) : null,
    searched ? null : el('div', { class: 'mt-2' }, el('button', { type: 'button', class: 'btn btn-sm btn-primary', onclick: (e) => searchNow(e.currentTarget) }, icon('search'),
      `Find it with 1 web search${D.mode === 'mock' ? '' : ` (~₹${(0.012 * (D.usd_to_inr || 88)).toFixed(2)})`}`)),
    el('div', { class: 'small text-secondary mt-2', text: 'Or type it yourself:' }),
    form, err);
}

async function searchNow(btn) {
  const out = await act(btn, 'Searching', () => api('POST', `/api/companies/${companyId}/find-website`),
    { ok: (o) => (o.found ? `Found ${o.found}${o.merged ? ' (merged with the existing company)' : ''}` : o.candidates?.length ? 'Not certain: pick one of the best guesses' : 'No website found'), fail: 'Search failed' });
  if (out?.found && !out.merged) { await api('POST', `/api/companies/${companyId}/process`).catch(() => {}); }
  if (out) { await load(); if (out.found) watch(); }
}

// ---------- ICP + credibility score: the five parts and their reasons
function icpCard() {
  const icp = D.company.icp;
  const recheck = el('button', { type: 'button', class: 'btn btn-sm btn-ghost-secondary', onclick: async (e) => {
    const out = await act(e.currentTarget, 'Checking', () => api('POST', `/api/companies/${companyId}/icp`), { ok: 'Score updated', fail: 'Could not check' });
    if (out) await load();
  } }, icon('refresh'), 'Re-check');
  if (!icp?.parts) {
    return card({ 'aria-labelledby': 'icp-h' }, cardTitle('Company fit (ICP)', 'icp-h'), D.company.domain ? recheck : null,
      el('div', { class: 'card-body' }, el('p', { class: 'text-secondary mb-0', text: D.company.domain ? 'Not scored yet. It is scored before research starts.' : 'Scored once its website is known.' })));
  }
  const pass = icp.pass;
  const bar = (p) => { const b = el('div', { class: 'progress-bar' }); b.style.setProperty('--p', (p.points / p.max).toFixed(4)); return el('div', { class: 'progress progress-sm meter', role: 'meter', 'aria-valuemin': 0, 'aria-valuemax': p.max, 'aria-valuenow': p.points, 'aria-label': p.label }, b); };
  return card({ 'aria-labelledby': 'icp-h' }, cardTitle('Company fit (ICP)', 'icp-h'),
    [badge(pass ? 'green' : 'yellow', `${icp.total}/100`, { iconName: pass ? 'check' : 'alert', title: `Researched only at ${icp.threshold} or above` }), recheck],
    el('div', { class: 'card-body' },
      el('p', { class: 'small text-secondary', text: pass ? `Passes: ${icp.total} is at or above the threshold of ${icp.threshold}.` : icp.skip ? `Fails: ${icp.skip.reason}.` : `Fails: ${icp.total} is below the threshold of ${icp.threshold}.` }),
      D.company.icp_override ? el('p', { class: 'small', text: 'You un-skipped this company, so the ICP check lets it through.' }) : null,
      el('dl', { class: 'icp-parts mb-0' }, icp.parts.map((p) => [
        el('dt', { class: 'd-flex align-items-center gap-2 small' }, el('span', { class: 'fw-medium', text: p.label }), el('span', { class: 'text-secondary ms-auto', text: `${p.points}/${p.max}` })),
        el('dd', { class: 'mb-2' }, bar(p), p.reasons.length ? el('div', { class: 'small text-secondary mt-1', text: p.reasons.join('; ') }) : null)])),
      icp.model ? el('p', { class: 'small text-secondary mt-2 mb-0', text: `Model check (Haiku): ${icp.model.kind.replace('_', ' ')}, ${icp.model.reason}` }) : null,
      el('p', { class: 'small text-secondary mt-2 mb-0', text: `Checked ${rel(icp.checked_at)}. Threshold and rules: Settings, Company fit.` })));
}

// ---------- email editor
const RULE_ROWS = [
  ['word_count', () => `Length ${BODY_MIN_WORDS}-${BODY_MAX_WORDS} words`],
  ['banned_phrase', () => 'No cliches or banned words'],
  ['em_dash', () => 'No em dashes'],
  ['exclamation', () => 'At most one exclamation mark'],
  ['bullets', () => 'No bullet lists'],
  ['placeholder', () => 'No unfilled placeholders'],
  ['subject', () => 'Subject short and plain'],
  ['markdown', () => 'Plain text, no markdown'],
  ['funding', () => 'No funding, rounds or investors'],
  ['i_sentences', () => 'At most 3 sentences start with "I"'],
  ['links', () => 'At most one link (GitHub)'],
  ['greeting', () => 'Greets them by name or as their team'],
  ['repeat', () => 'Opening and subject unlike recent emails'],
  ['voice', () => 'Written as Kartik ("my resume")'],
  ['contractions', () => 'Typed like a person (I\'m, I\'d, it\'s)'],
  ['punchy', () => 'At least one short sentence'],
  ['lists', () => 'At most one "X, Y and Z" list'],
  ['tone', () => 'Ideas as suggestions, never criticism'],
  ['ask', () => 'Asks for a 15-minute call'],
];

function emailCard(email) {
  const editable = email.status === 'ready';
  const contact = D.contacts.find((c) => c.is_primary) || D.contacts[0];
  const subject = el('input', { class: 'form-control subject-input mb-2', id: 'subject', value: email.subject, 'aria-label': 'Subject', readonly: !editable || null });
  const body = el('textarea', { class: 'form-control body-input', id: 'body', rows: 16, 'aria-label': 'Email body', readonly: !editable || null });
  body.value = email.body;
  const counter = el('span', { class: 'badge counter', 'aria-live': 'polite' });
  const saveBtn = el('button', { type: 'button', class: 'btn btn-sm', onclick: (e) => save(e.currentTarget, email) }, 'Save changes');
  const saveState = el('span', { class: 'small text-secondary save-state', 'aria-live': 'polite' });

  // The rule rows are built once; each check only flips a class and two text nodes.
  const rows = RULE_ROWS.map(([rule, label]) => {
    const ok = icon('check'); const no = icon('x'); const why = el('span', { class: 'text-secondary' });
    const li = el('li', { class: 'ok' }, ok, no, el('span', {}, label(), why));
    return { rule, li, ok, no, why, state: null };
  });
  const checks = el('ul', { class: 'checks', 'aria-label': 'Writing rules' }, rows.map((r) => r.li));

  // The body grows with its text so the whole email, signature included, is visible without an inner scrollbar.
  // Chrome and Edge do this in CSS (field-sizing: content); elsewhere it is measured once per frame, not per key.
  const cssSizing = globalThis.CSS?.supports?.('field-sizing', 'content');
  let fitQueued = false;
  const fit = () => {
    if (cssSizing || fitQueued) return;
    fitQueued = true;
    requestAnimationFrame(() => { fitQueued = false; body.style.height = 'auto'; body.style.height = `${body.scrollHeight + 4}px`; });
  };
  body.addEventListener('input', fit);

  function refresh() {
    const r = checkRules({ subject: subject.value, body: body.value, signature: D.signature, track: D.company.track || 'job' });
    const inRange = r.words >= BODY_MIN_WORDS && r.words <= BODY_MAX_WORDS;
    counter.textContent = `${r.words} words`;
    counter.className = `badge counter bg-${inRange ? 'green' : 'red'}-lt`;
    for (const row of rows) {
      const bad = r.issues.filter((i) => i.rule === row.rule);
      const text = bad.length ? `: ${bad.map((b) => b.detail).join('; ')}` : '';
      const state = bad.length ? 'no' : 'ok';
      if (row.state !== state) { row.li.className = state; row.ok.style.display = bad.length ? 'none' : ''; row.no.style.display = bad.length ? '' : 'none'; row.state = state; }
      if (row.why.textContent !== text) row.why.textContent = text;
    }
    saveBtn.hidden = !editable || !dirty;
    return r;
  }
  // Typing never waits on the checks: they run once the keyboard pauses for 150 ms.
  const refreshSoon = debounce(refresh, 150);
  for (const input of [subject, body]) {
    input.addEventListener('input', () => {
      if (!dirty) { dirty = true; saveState.textContent = 'Unsaved changes'; saveBtn.hidden = !editable; }
      refreshSoon();
    });
  }
  editor = { subject, body, refresh, email, fit };
  refresh();

  const att = el('span', { id: 'att-name', class: 'text-secondary', text: 'Resume' });
  const to = contact
    ? el('span', {}, el('strong', { text: contact.email }), contact.name ? el('span', { class: 'text-secondary', text: ` (${contact.name}${contact.role ? `, ${contact.role}` : ''})` }) : null)
    : el('span', { class: 'text-secondary', text: 'No contact' });

  return card({ 'aria-labelledby': 'email-h' }, cardTitle(email.status === 'ready' ? 'Email' : 'Email (in Gmail, read only)', 'email-h'), counter,
    el('div', { class: 'card-body' },
      el('div', { class: 'email-to' },
        el('span', { class: 'k', text: 'To' }), to,
        el('span', { class: 'k', text: 'Attach' }), el('span', {}, icon('file', 'icon icon-sm'), ' ', att)),
      el('label', { class: 'visually-hidden', for: 'subject', text: 'Subject' }), subject,
      el('label', { class: 'visually-hidden', for: 'body', text: 'Body' }), body,
      checks,
      email.proof?.reason ? el('div', { class: 'text-secondary small mt-2', text: `Main example: ${email.proof.reason}` }) : null,
      email.angle ? el('div', { class: 'd-flex flex-wrap align-items-center gap-2 small mt-2' }, badge(email.angle === 'gap' ? 'azure' : 'secondary', email.angle === 'gap' ? 'Angle: question' : 'Angle: pattern', { iconName: email.angle === 'gap' ? 'sparkles' : 'layout' }),
        email.proof?.plan ? badge('secondary', '30-day plan', { iconName: 'calendar' }) : null,
        email.proof?.ps ? badge('secondary', 'P.S.', { iconName: 'edit' }) : null,
        el('span', { class: 'text-secondary', text: email.angle === 'gap' ? 'Asks a "do you already...?" question, then shows his matching proof. Check its premise is sourced.' : 'Names a problem teams like theirs usually hit, then shows his matching proof with its number.' })) : null,
      el('div', { class: 'd-flex align-items-center gap-2 mt-3' }, saveBtn, saveState)),
    el('div', { class: 'card-footer' }, actionsBar(email)));
}

// The Send button: one email, from his Gmail, after a confirm naming the recipient. Disabled with the reason.
function sendControls(email) {
  const v = D.send?.[email.id] || {};
  if (v.state === 'queued') {
    return [el('span', { class: 'badge bg-blue-lt badge-lg' }, icon('clock'), el('span', { class: 'pl', text: `Queued, sends at ${hhmm(v.scheduledAt)}` })),
      el('button', { type: 'button', class: 'btn btn-sm', onclick: (e) => cancelSend(e.currentTarget, email) }, 'Cancel send')];
  }
  if (v.state === 'sending') return [el('span', { class: 'badge bg-blue-lt badge-lg' }, icon('send'), el('span', { class: 'pl', text: 'Sending now' }))];
  // Already emailed (as another row): no Send button at all, just the reason and a link to that email.
  if (v.code === 'duplicate') {
    return [el('span', { class: 'note text-danger fw-medium', text: v.reason }),
      D.contacted?.company_id && D.contacted.company_id !== D.company.id ? el('a', { class: 'btn btn-sm', href: `/company/${D.contacted.company_id}` }, 'Open that email') : null].filter(Boolean);
  }
  const btn = el('button', { type: 'button', class: 'btn btn-primary', id: 'send-btn', onclick: (e) => sendEmail(e.currentTarget, email) }, icon('send'), email.kind === 'followup' ? 'Send follow-up' : 'Send');
  const out = [btn];
  if (!v.can) {
    disable(btn, v.reason || 'Cannot send right now');
    out.push(el('span', { class: 'note send-why', text: v.reason || 'Cannot send right now' }));
    if (v.code === 'needs_review') out.push(el('button', { type: 'button', class: 'btn btn-sm', onclick: (e) => markChecked(e.currentTarget, email) }, icon('check'), 'I checked it'));
    out.push(...fixControls(v.fix, { mock: D.mode === 'mock', onFree: (b) => freeFix(b, email), onPaid: (b) => paidFix(b, email) }));
  }
  if (v.error && v.state === 'failed') out.push(el('span', { class: 'note text-danger', text: `Last try failed: ${v.error}` }));
  return out;
}

const hhmm = (t) => (t ? new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '');

function actionsBar(email) {
  const gmailOn = D.gmail?.connected;
  const bar = el('div', { class: 'actions-bar' });
  if (email.stale_gmail_draft) {
    bar.append(el('div', { class: 'alert alert-warning w-100 mb-2 py-2' }, icon('alert'), el('strong', { text: ` ${STALE_DRAFT_TEXT}. ` }), `The draft "${email.stale_gmail_draft.subject}" in Gmail is an older version. The app never edits or deletes Gmail drafts, so delete it there so it is not sent by mistake.`));
  }
  if (email.status === 'ready') {
    const queued = ['queued', 'sending'].includes(D.send?.[email.id]?.state);
    const primary = el('button', { type: 'button', class: 'btn', id: 'draft-btn', onclick: (e) => createDraft(e.currentTarget, email) },
      icon(gmailOn ? 'mail' : 'download'), gmailOn ? 'Create Gmail draft' : 'Download .eml');
    if (!email.to_email) disable(primary, 'Add a contact first');
    if (D.send?.[email.id]?.code === 'duplicate') disable(primary, 'Already emailed this company');
    if (queued) disable(primary, 'Queued to send; cancel the send first');
    bar.append(...sendControls(email), primary,
      el('button', { type: 'button', class: 'btn', onclick: (e) => regenerate(e.currentTarget) }, icon('refresh'), 'Regenerate'),
      el('button', { type: 'button', class: 'btn', onclick: editContact }, icon('edit'), 'Edit contact'));
    if (!gmailOn) bar.append(el('span', { class: 'note', text: 'Gmail is not connected, so the email downloads as a file you can open in your mail app.' }));
  } else if (email.status === 'drafted') {
    bar.append(...sendControls(email), el('a', { class: 'btn', href: 'https://mail.google.com/mail/u/0/#drafts', target: '_blank', rel: 'noopener noreferrer' }, icon('external'), 'Open Gmail drafts'),
      el('span', { class: 'note', text: 'Send here sends this Gmail draft as it is now (edits you made in Gmail included).' }));
    if (D.mode === 'mock') bar.append(el('button', { type: 'button', class: 'btn btn-sm btn-ghost-secondary', onclick: (e) => mockAct(e.currentTarget, 'simulate-send', { daysAgo: 7 }, 'Marked as sent 7 days ago (demo)') }, 'Simulate send (demo)'));
  } else if (email.status === 'sent') {
    bar.append(el('span', { class: 'note', text: email.send_state === 'bounced' ? `Bounced ${fmtDate(email.bounced_at)}. This address is now on the do-not-contact list.` : `Sent ${fmtDate(email.sent_at)}${email.sent_via === 'app' ? ' from the dashboard' : ''}. Waiting for a reply.` }));
    if (D.mode === 'mock') bar.append(el('button', { type: 'button', class: 'btn btn-sm btn-ghost-secondary', onclick: (e) => mockAct(e.currentTarget, 'simulate-reply', {}, 'Reply simulated (demo)') }, 'Simulate reply (demo)'));
  }
  bar.append(el('span', { class: 'spacer' }));
  if (!['skipped', 'suppressed', 'interview', 'rejected', 'sent', 'replied'].includes(D.company.stage) && !email?.sent_at) {
    bar.append(el('button', { type: 'button', class: 'btn btn-sm btn-ghost-danger', onclick: (e) => skip(e.currentTarget) }, icon('skip'), 'Not a fit'));
  }
  return bar;
}

// ---------- right column: why this company
const sub = (text) => el('div', { class: 'subheader', text });

function whyCard() {
  const b = D.research?.brief;
  const post = D.jobPosts[0];
  const c = D.company;
  const parts = [];
  const f = c.funding;
  if (c.track === 'funded' && f) {
    parts.push(sub('Recent funding'),
      el('div', { class: 'fact' }, [f.amount, f.round && `${f.round} round`].filter(Boolean).join(', ') || 'Funding round', f.investors ? ` led by ${f.investors}` : '',
        f.date ? el('span', { class: 'date', text: fmtDate(f.date) }) : null,
        f.url ? el('a', { class: 'src', href: f.url, target: '_blank', rel: 'noopener noreferrer', text: f.publisher || hostOf(f.url) || 'article' }) : null),
      f.title ? el('p', { class: 'small text-secondary mb-1', text: f.title }) : null,
      el('p', { class: 'small text-secondary mb-0', text: 'Found through funding news. The email is about what they build and never mentions the round.' }));
  }
  if (post) {
    const alert = post.source?.startsWith('alert:') ? post.source.slice(6) : null;
    parts.push(sub('Job post'), el('div', { class: 'fact' }, alert ? post.title : extLink(post.url, post.title), post.location ? el('span', { class: 'date', text: post.location }) : null),
      alert ? el('div', { class: 'd-flex flex-wrap align-items-center gap-2 my-1' }, badge('secondary', `From a ${alert[0].toUpperCase()}${alert.slice(1)} job alert`, { iconName: 'bell' }),
        el('a', { class: 'btn btn-sm', href: post.url, target: '_blank', rel: 'noopener noreferrer' }, icon('external'), 'Apply link')) : null,
      post.posted_at ? el('p', { class: 'small text-secondary mb-1', text: `Posted ${fmtDate(post.posted_at)}` }) : null,
      post.match_reason ? el('p', { class: 'small text-secondary mb-0', text: post.match_reason }) : null);
  }
  const sb = c.score_breakdown;
  if (sb?.parts?.length) {
    parts.push(el('details', { class: 'mt-3' }, el('summary', { class: 'small fw-medium', style: 'cursor:pointer', text: `Ranking score ${sb.total ?? c.score}` }),
      el('ul', { class: 'small score-list' }, sb.parts.map((x) => el('li', {}, el('strong', { text: `${x.points > 0 ? '+' : ''}${x.points} ` }), x.why)))));
  }
  const wrap = (kids) => card({ class: 'card why', 'aria-label': 'Why this company' }, cardTitle('Why this company'), trackPill(c.track), el('div', { class: 'card-body' }, kids));
  if (!b) {
    parts.push(el('p', { class: 'text-secondary mt-3 mb-0', text: 'Not researched yet.' }));
    return wrap(parts);
  }
  const fact = (x, extra) => el('div', { class: 'fact' }, x.text || x.name, extra ? el('span', { class: 'date', text: extra }) : null, x.source_url ? el('a', { class: 'src', href: x.source_url, target: '_blank', rel: 'noopener noreferrer', text: hostOf(x.source_url) || 'source' }) : null);
  if (b.what_they_build) parts.push(sub('What they build'), fact(b.what_they_build), b.who_for ? fact(b.who_for) : null);
  if (b.hooks?.length) parts.push(sub('Hooks to your work'), el('div', {}, b.hooks.map((h) => el('div', { class: 'hook' }, h.hook, ' ', h.source_url ? el('a', { class: 'small', href: h.source_url, target: '_blank', rel: 'noopener noreferrer', text: hostOf(h.source_url) }) : null))));
  if (b.recent?.length) parts.push(sub('Recent'), el('div', {}, b.recent.map((r) => fact(r, r.date))));
  if (b.tech_stack?.length) parts.push(sub('Tech stack'), el('div', { class: 'd-flex flex-wrap gap-1' }, b.tech_stack.map((t) => el('a', { class: 'badge bg-secondary-lt', href: t.source_url, target: '_blank', rel: 'noopener noreferrer', text: t.name }))));
  const links = [b.linkedin_url && extLink(b.linkedin_url, 'LinkedIn'), b.github_url && extLink(b.github_url, 'GitHub'), (b.careers_url || D.company.careers_url) && extLink(b.careers_url || D.company.careers_url, 'Careers')].filter(Boolean);
  if (links.length) parts.push(el('div', { class: 'd-flex flex-wrap gap-3 small mt-3' }, links));
  parts.push(el('div', { class: 'd-flex flex-wrap align-items-center gap-2 small text-secondary mt-3' }, `Research depth: ${D.research.mode || 'deep'}.`, deepButton()));
  parts.push(contactBlock());
  const email = initialEmail();
  if (email?.checker) parts.push(checkerBlock(email.checker));
  return wrap(parts);
}

function contactBlock() {
  const c = D.contacts.find((x) => x.is_primary) || D.contacts[0];
  if (!c) return el('div', {}, sub('Contact'), el('p', { class: 'small text-secondary mb-0', text: 'No public address found.' }));
  const [how, level] = SOURCE_WORDS[c.source_kind] || ['Found on a public page', 2];
  const conf = el('span', { class: `conf c${level}`, 'aria-hidden': 'true' }, el('i'), el('i'), el('i'));
  const type = c.contact_type || (c.name ? 'person' : 'company');
  const leaders = (D.people || []).filter((p) => /founder|ceo|cto/i.test(p.role));
  return el('div', {}, sub('Contact'),
    el('dl', { class: 'kv' },
      el('dt', { text: 'Email' }), el('dd', { text: c.email }),
      el('dt', { text: 'Type' }), el('dd', {}, type === 'founder' ? badge('green', CONTACT_TYPE.founder, { iconName: 'user' }) : CONTACT_TYPE[type] || type),
      c.name ? [el('dt', { text: 'Name' }), el('dd', { text: `${c.name}${c.role ? `, ${c.role}` : ''}` })] : null,
      c.greet_name ? [el('dt', { text: 'Greets' }), el('dd', { text: `${c.greet_name} (named on their site)` })] : null,
      el('dt', { text: 'Confidence' }), el('dd', {}, conf, `${level === 3 ? 'High' : 'Medium'}: ${how}`),
      el('dt', { text: 'Proof' }), el('dd', {}, extLink(c.source_url))),
    leaders.length ? el('div', { class: 'small text-secondary mt-2' }, 'Founders found: ',
      ...leaders.flatMap((p, i) => [i ? '; ' : '', `${p.name} (${p.role}) `, extLink(p.source_url, hostOf(p.source_url))])) : null,
    el('button', { type: 'button', class: 'btn btn-sm btn-ghost-secondary mt-2', onclick: editContact }, icon('edit'), 'Edit contact'));
}

function checkerBlock(ch) {
  const claims = ch.claims || [];
  const sent = !!initialEmail()?.sent_at;
  if (sent) {
    return el('details', { class: 'small' }, el('summary', { class: 'subheader', style: 'cursor:pointer', text: `Fact check before sending (${claims.filter((c) => c.verified).length} of ${claims.length} claims backed)` }),
      el('ul', { class: 'claims small mt-2' }, claims.map((c) => el('li', { class: c.verified ? 'ok' : 'no' }, icon(c.verified ? 'check' : 'x'), el('div', { text: c.claim })))));
  }
  return el('div', {},
    el('div', { class: 'subheader d-flex align-items-center gap-2' }, 'Fact check', ch.passed ? badge('green', 'Passed', { iconName: 'check' }) : badge('yellow', 'Flagged', { iconName: 'alert' })),
    ch.edited_by_user ? el('p', { class: 'small text-secondary', text: 'You edited the email after the fact check. Rules are re-checked live; claims you added are not.' }) : null,
    claims.length ? el('ul', { class: 'claims small' }, claims.map((c) => el('li', { class: c.verified ? 'ok' : 'no' }, icon(c.verified ? 'check' : 'x'),
      el('div', {}, el('span', { text: c.claim }), ' ',
        c.source_url ? el('a', { href: c.source_url, target: '_blank', rel: 'noopener noreferrer', text: hostOf(c.source_url) }) : null,
        !c.source_url && c.evidence ? el('span', { class: 'text-secondary', text: `resume: "${String(c.evidence).slice(0, 80)}"` }) : null,
        c.why ? el('div', { class: 'text-danger', text: c.why }) : null)))) : null,
    (ch.issues || []).filter((i) => !/unsupported_(company|candidate)_claim/.test(i.rule)).map((i) => el('p', { class: 'small text-danger mb-1', text: i.detail })));
}

// ---------- resume
async function resumeCard() {
  const box = card({ id: 'resume', 'aria-labelledby': 'resume-h' }, cardTitle('Resume attached to this email', 'resume-h'), null, el('div', { class: 'card-body' }, skeleton('line', 3)));
  loadResume(box);
  return box;
}

async function loadResume(box) {
  let r;
  const fill = (title, actions, ...body) => { const fresh = card({ id: 'resume', 'aria-labelledby': 'resume-h' }, cardTitle(title, 'resume-h'), actions, el('div', { class: 'card-body' }, body)); box.replaceChildren(...fresh.childNodes); };
  try { r = await api('GET', `/api/companies/${companyId}/resume`); } catch (err) {
    fill('Resume', null, el('p', { class: 'text-secondary mb-0', text: `Could not load the resume: ${err.message}` }));
    return;
  }
  const attName = document.getElementById('att-name');
  if (!r.available) {
    fill('Resume', null, emptyState({ iconName: 'file', title: 'Base resume not found', text: r.error }));
    return;
  }
  const row = r.row;
  const tailored = r.using === 'tailored' && row?.built && !row?.error;
  if (attName) attName.textContent = tailored ? row.file_name : 'Your base resume PDF';
  const segBtn = (label, on, useTailored) => el('button', { type: 'button', class: `nav-link${on ? ' active' : ''}`, 'aria-pressed': String(on), onclick: (e) => switchResume(e.currentTarget, useTailored, box) }, label);
  const seg = el('div', { class: 'nav nav-segmented nav-sm', role: 'group', 'aria-label': 'Which resume to attach' },
    segBtn('Tailored', r.using === 'tailored', true), segBtn('Base', r.using === 'base', false));
  if (!r.tailorSetting) for (const b of seg.querySelectorAll('button')) disable(b, 'Tailoring is off in Settings > Resume');
  const frame = el('iframe', { class: 'resume-frame', title: 'Resume preview', src: `${r.previewUrl}?t=${Date.now()}`, sandbox: '', loading: 'lazy' });
  const changes = tailored && row.changes?.length
    ? el('ul', { class: 'changes' }, row.changes.map((c) => el('li', { text: c.text })))
    : el('p', { class: 'text-secondary small', text: r.using === 'base' ? 'Your base resume is attached unchanged.' : row?.error ? `Tailoring failed: ${row.error}. The base resume will be attached.` : 'Not tailored yet. It is built when the email is written.' });
  fill('Resume attached to this email', [seg,
    el('a', { class: 'btn btn-sm', href: `${r.pdfUrl}?download=1` }, icon('download'), 'PDF'),
    el('button', { type: 'button', class: 'btn btn-sm btn-ghost-secondary', onclick: (e) => rebuildResume(e.currentTarget, box) }, icon('refresh'), 'Rebuild')],
  el('div', { class: 'row g-3' },
    el('div', { class: 'col-lg-7' }, frame),
    el('div', { class: 'col-lg-5' },
      tailored && row.why ? el('p', { class: 'small mb-2' }, el('strong', { text: 'Why these projects first: ' }), row.why) : null,
      el('h3', { class: 'h4', text: 'What changed vs your base resume' }), changes,
      tailored ? el('p', { class: 'small text-secondary mt-3 mb-0' }, `${row.role} focus, ${row.pages} page${row.pages === 1 ? '' : 's'}. `,
        'Only order and selection change. Every word comes from your base resume, checked in code before the PDF is made.') : null)));
}

async function switchResume(btn, useTailored, box) {
  await act(btn, 'Switching', () => api('POST', `/api/companies/${companyId}/resume`, { use_tailored: useTailored }), { ok: useTailored ? 'Tailored resume will be attached' : 'Base resume will be attached' });
  loadResume(box);
}
async function rebuildResume(btn, box) {
  const out = await act(btn, 'Rebuilding', () => api('POST', `/api/companies/${companyId}/resume/rebuild`), { ok: 'Resume rebuilt' });
  if (out) loadResume(box);
}

// ---------- follow-up, reply, timeline, outcome
function followupCard() {
  const f = D.emails.find((e) => e.kind === 'followup');
  if (!f) return null;
  return card({}, cardTitle('Follow-up'),
    categoryOf(f) || statusPill({ key: 'followup', tone: 'accent', icon: 'reply', label: f.status }),
    el('div', { class: 'card-body' },
      el('p', { class: 'small text-secondary', text: 'Goes in the same Gmail thread. It is never sent on its own: press Send, or send the draft from Gmail.' }),
      el('div', { class: 'reply', text: `${f.subject}\n\n${f.body}` })),
    ['ready', 'drafted'].includes(f.status) ? el('div', { class: 'card-footer' }, el('div', { class: 'actions-bar' }, ...sendControls(f),
      f.status === 'ready' ? el('button', { type: 'button', class: 'btn', onclick: (e) => createDraft(e.currentTarget, f) }, icon('mail'), D.gmail?.connected ? 'Create follow-up draft' : 'Download .eml') : null)) : null);
}

function replyCard() {
  const e = initialEmail();
  // Their replies in full (newest first), with the kind and where the answer stands.
  if ((D.replies || []).length) {
    return el('div', {}, D.replies.map((r) => {
      const draft = r.draft_email_id ? D.emails.find((x) => x.id === r.draft_email_id) : null;
      return card({ class: 'card card-status-start-wrap mb-3' }, cardTitle(`${r.from_name || r.from_email} replied ${rel(r.received_at)}`),
        statusPill({ key: 'replied', tone: r.state === 'draft_ready' ? 'accent' : 'good', icon: 'reply', label: r.state_label }),
        el('div', { class: 'card-status-start bg-teal' }),
        el('div', { class: 'card-body' },
          el('div', { class: 'small text-secondary mb-2' }, r.kind_label ? badge('teal', r.kind_label) : null, ` From ${r.from_email}${r.state_reason ? ` · ${r.state_reason}` : ''}`),
          el('div', { class: 'reply', text: r.body }),
          draft ? el('div', { class: 'mt-3' },
            el('div', { class: 'fw-medium small mb-1', text: draft.sent_at ? `Your answer, sent ${fmtDate(draft.sent_at)}` : 'Your answer (draft)' }),
            el('div', { class: 'reply', text: `${draft.subject}\n\n${draft.body}` })) : null),
        draft && !draft.sent_at ? el('div', { class: 'card-footer' }, el('a', { class: 'btn btn-primary', href: `/review#${draft.id}` }, icon('eye'), 'Review and send the answer')) : null);
    }));
  }
  if (!e?.replied_at) return null;
  return card({ class: 'card card-status-start-wrap' }, cardTitle(`They replied ${rel(e.replied_at)}`), statusPill({ key: 'replied', tone: 'good', icon: 'reply', label: 'Replied' }),
    el('div', { class: 'card-status-start bg-teal' }),
    el('div', { class: 'card-body' },
      e.reply_snippet ? el('div', { class: 'reply', text: e.reply_snippet }) : null,
      el('p', { class: 'small text-secondary mt-2 mb-0', text: 'Read the full reply in Gmail, then mark the outcome here.' })));
}

async function timelineCard() {
  // Drawn at once with a skeleton; the history fills in when it arrives, so it never holds up the page.
  const sk = el('div', {}, skeleton('line', 3));
  const bodyEl = el('div', { class: 'card-body' }, sk);
  const box = card({ 'aria-labelledby': 'tl-h' }, cardTitle('History', 'tl-h'), null, bodyEl);
  fillTimeline(bodyEl, sk);
  return box;
}

async function fillTimeline(box, sk) {
  try {
    const { items } = await api('GET', `/api/companies/${companyId}/timeline`);
    sk.remove();
    box.append(items.length ? el('ol', { class: 'history' }, items.slice().reverse().map((t) => el('li', { class: t.tone === 'bad' ? 'bad' : '' },
      el('div', { class: 'when', text: fmtDate(t.at) }), el('div', {}, el('strong', { text: t.label }), t.detail ? el('span', { class: 'text-secondary', text: ` ${t.detail}` }) : null))))
      : el('p', { class: 'text-secondary small mb-0', text: 'Nothing yet.' }));
  } catch (err) { sk.remove(); box.append(el('p', { class: 'text-secondary mb-0', text: err.message })); }
  return box;
}

function outcomeCard() {
  const stage = D.company.stage;
  if (!['drafted', 'sent', 'replied', 'interview', 'rejected'].includes(stage)) return null;
  const btn = (outcome, label, iconName) => el('button', { type: 'button', class: stage === outcome ? 'btn btn-primary' : 'btn', 'aria-pressed': String(stage === outcome),
    onclick: (e) => act(e.currentTarget, 'Saving', () => api('POST', `/api/companies/${companyId}/outcome`, { outcome }), { ok: `Marked as ${outcome}` }).then((o) => o && load()) }, icon(iconName), label);
  return card({}, cardTitle('Outcome'), null, el('div', { class: 'card-body' },
    el('p', { class: 'small text-secondary', text: 'Got a call or a no? Record it so the queue stays accurate.' }),
    el('div', { class: 'btn-list' }, btn('interview', 'Interview', 'star'), btn('rejected', 'Rejected', 'x'))));
}

// ---------- actions
const initialEmail = () => D.emails.find((e) => e.kind === 'initial');

async function save(btn, email) {
  if (!editor) return true;
  const out = await act(btn, 'Saving', () => api('PUT', `/api/emails/${email.id}`, { subject: editor.subject.value, body: editor.body.value }), { ok: 'Saved' });
  if (out) { dirty = false; editor.refresh(); const s = btn?.parentElement?.querySelector('.save-state'); if (s) s.textContent = 'Saved'; }
  return !!out;
}

async function createDraft(btn, email) {
  if (email.kind === 'initial' && dirty && !(await save(null, email))) return;
  if (email.kind === 'initial' && editor) {
    const r = editor.refresh();
    if (!r.passed && !(await confirmDialog({ title: 'Some writing rules fail', body: r.issues.map((i) => i.detail).join('. '), confirm: 'Create anyway' }))) return;
  }
  const out = await act(btn, D.gmail?.connected ? 'Creating draft' : 'Preparing file', () => api('POST', `/api/emails/${email.id}/draft`), { fail: 'Could not create the draft' });
  if (!out) return;
  if (out.ok) {
    toast('Draft created in Gmail with the resume attached. Open Gmail to read and send it.', { action: { label: 'Open Gmail', run: () => window.open('https://mail.google.com/mail/u/0/#drafts', '_blank', 'noopener') } });
    dirty = false;
    await load();
  } else {
    location.href = out.url;
    toast('Downloaded the .eml file with the resume attached. Open it in your mail app to send.', { tone: 'info' });
  }
}

async function sendEmail(btn, email) {
  if (email.kind === 'initial' && dirty && !(await save(null, email))) return;
  const att = email.kind === 'initial' ? (document.getElementById('att-name')?.textContent || 'your resume') : null;
  const ok = await confirmDialog({
    title: `Send to ${email.to_email}?`,
    body: `One email from ${D.gmail?.email || D.fromEmail} to ${email.to_email}${att ? `, with ${att} attached` : ''}. It goes out from your Gmail and cannot be unsent.`,
    confirm: 'Send now',
  });
  if (!ok) return;
  const out = await act(btn, 'Sending', () => api('POST', `/api/emails/${email.id}/send`), { fail: 'Not sent' });
  if (!out) { await load(); return; }
  if (out.sent) toast(out.already ? 'It was already sent.' : 'Sent from your Gmail.');
  else if (out.queued) toast(`Queued. It sends at ${hhmm(out.at)} (one email every few minutes).`);
  else if (out.held) toast(`Held: ${out.held}`, { tone: 'info' });
  dirty = false;
  await load();
}

async function cancelSend(btn, email) {
  const out = await act(btn, 'Cancelling', () => api('POST', `/api/emails/${email.id}/send/cancel`), { ok: 'Send cancelled' });
  if (out) await load();
}

// "Fix (free)": code repairs, no model call. "Rewrite with AI": only offered for a fact problem code cannot fix.
async function freeFix(btn, email) {
  const out = await act(btn, 'Fixing', () => api('POST', `/api/emails/${email.id}/autofix`), { ok: (o) => freeFixMessage(o) });
  if (out) { dirty = false; await load(); }
}

async function paidFix(btn, email) {
  const out = await act(btn, 'Rewriting', () => api('POST', `/api/emails/${email.id}/rewrite`), { ok: (o) => (o.email?.needs_review ? 'Rewritten; one thing still needs your check' : 'Rewritten') });
  if (out) { dirty = false; await load(); }
}

async function markChecked(btn, email) {
  const ok = await confirmDialog({ title: 'Mark this email as checked?', body: 'You read the flagged claims and the email is correct as it is. It can then be sent.', confirm: 'Yes, I checked it' });
  if (!ok) return;
  const out = await act(btn, 'Saving', () => api('POST', `/api/emails/${email.id}/reviewed`), { ok: 'Marked as checked' });
  if (out) await load();
}

async function regenerate(btn) {
  const ok = await confirmDialog({ title: 'Write this email again?', body: `${dirty ? 'Your unsaved edits will be lost. ' : ''}${D.mode === 'mock' ? '' : 'This makes a new Claude API call (about $0.01). '}The new version is checked against the same rules.`, confirm: 'Regenerate' });
  if (!ok) return;
  const out = await act(btn, 'Writing', () => api('POST', `/api/companies/${companyId}/regenerate`), { ok: 'New version written' });
  if (out) { dirty = false; await load(); }
}

function editContact() {
  const c = D.contacts.find((x) => x.is_primary);
  formDialog({
    title: c ? 'Edit contact' : 'Add a contact',
    intro: 'Only use an address published on a public page (careers, contact, a job post). Never a guessed one.',
    submit: 'Save contact',
    fields: [
      { name: 'email', label: 'Email', type: 'email', value: c?.email, required: true },
      { name: 'source_url', label: 'Public page where it is published', type: 'url', value: c?.source_kind === 'added_by_kartik' ? c.source_url : '', placeholder: 'https://company.com/careers', required: true },
      { name: 'name', label: 'Name', value: c?.name || '', help: 'Optional' },
      { name: 'role', label: 'Role', value: c?.role || '', help: 'Optional, e.g. Talent partner' },
    ],
    onSubmit: async (v) => {
      await api('POST', `/api/companies/${companyId}/contact`, { email: v.email, source_url: v.source_url, name: v.name || null, role: v.role || null });
      toast('Contact saved');
      await load();
    },
  });
}

async function skip(btn) {
  const ok = await confirmDialog({ title: `Mark ${D.company.name} as not a fit?`, body: 'It leaves your to-do list and nothing more is written to it. You can undo this.', confirm: 'Not a fit', danger: true });
  if (!ok) return;
  const out = await act(btn, 'Saving', () => api('POST', `/api/companies/${companyId}/skip`));
  if (!out) return;
  toast(`${D.company.name} marked as not a fit`, { tone: 'info', action: { label: 'Undo', run: () => unskip(null) } });
  const q = queue().filter((id) => id !== companyId);
  sessionStorage.setItem('reviewQueue', JSON.stringify(q));
  await load();
}

async function unskip(btn) {
  const out = await act(btn, 'Restoring', () => api('POST', `/api/companies/${companyId}/unskip`), { ok: 'Back in the queue', fail: 'Could not undo' });
  if (out) await load();
}

// Spend search money on this one company: up to 3 web searches, then the email is rewritten from the new brief.
const DEEP_STAGES = ['found', 'researched', 'contact_found', 'no_contact', 'email_ready'];
function deepButton() {
  const e = initialEmail();
  if (D.research?.mode === 'deep' || !DEEP_STAGES.includes(D.company.stage) || (e && e.status !== 'ready')) return null;
  return el('button', { type: 'button', class: 'btn btn-sm', title: 'Up to 3 web searches for news and posts about this company, then the email is rewritten. About $0.035.', onclick: deepResearch }, icon('search'), 'Deep research (~₹3)');
}

async function deepResearch(ev) {
  const btn = ev.currentTarget;
  if (dirty && !(await confirmDialog({ title: 'Discard your edits?', body: 'Deep research rewrites the email from the new research.', confirm: 'Discard and research', danger: true }))) return;
  const out = await act(btn, 'Starting', () => api('POST', `/api/companies/${companyId}/deep-research`), { ok: (r) => `Deep research started (about ${inr(r.estimate_usd, D.usd_to_inr)})` });
  if (out) { dirty = false; setTimeout(async () => { await load(); watch(); }, 1200); }
}

async function retry(btn, msg = 'Started again') {
  const out = await act(btn, 'Starting', () => api('POST', `/api/companies/${companyId}/retry`), { ok: msg });
  if (out) { await load(); watch(); }
}

async function mockAct(btn, what, body, msg) {
  const e = initialEmail();
  const out = await act(btn, 'Working', () => api('POST', `/api/mock/emails/${e.id}/${what}`, body), { ok: msg });
  if (out) setTimeout(load, 2500);
}

// While the company is being worked on, poll its status and reload when it settles.
let watching = false;
async function watch() {
  if (watching) return;
  watching = true;
  await pollUntil(async () => {
    const s = await api('GET', `/api/companies/${companyId}/status`);
    if (s.status.key !== 'working' && s.status.key !== 'queued') return s;
    // Only the header and banners change while it works; the editor, resume and history are left alone.
    if (s.status.label !== S?.status.label) { S = s; renderTop(); }
    return null;
  }, { ms: 2500, max: 300_000 });
  watching = false;
  await load();
}

// ---------- render
function renderTop() {
  const top = document.getElementById('top');
  if (top) top.replaceChildren(head(), ...banners());
}

// cards get a 1rem gap; gutter rows already carry it in their columns
const spaced = (node) => { node?.classList.add(node.classList.contains('row') ? 'mt-0' : 'mt-3'); return node; };

async function render() {
  const email = initialEmail();
  const kids = [el('div', { id: 'top' }, head(), ...banners())];
  if (email) {
    kids.push(twoCols(emailCard(email), whyCard()));
    kids.push(spaced(replyCard()), spaced(followupCard()));
    kids.push(spaced(await resumeCard()));
  } else if (D.research) {
    editor = null;
    kids.push(twoCols(
      el('section', { class: 'card' }, emptyState({ iconName: 'mail', title: 'No email yet',
        text: S.status.key === 'no_contact' ? 'An email is written once there is a public contact.' : S.status.key === 'working' ? 'The email is being written now.' : 'The email is written after a contact is found.' })),
      whyCard()));
  } else {
    editor = null;
    kids.push(el('div', { class: 'card' }, emptyState({ iconName: 'search', title: 'Not researched yet', text: 'Research, the contact and the email appear here as each step finishes.' })));
  }
  kids.push(spaced(icpCard()));
  kids.push(spaced(twoCols(await timelineCard(), outcomeCard())));
  main.replaceChildren(...kids.filter(Boolean));
  editor?.fit();
  main.setAttribute('aria-busy', 'false');
  revealOnce(main);
  document.title = `${D.company.name} - Job Outreach`;
}

async function load() {
  try {
    [D, S] = await Promise.all([api('GET', `/api/companies/${companyId}`), api('GET', `/api/companies/${companyId}/status`)]);
    modeChips(chips, D);
    dirty = false;
    await render();
    if (['working', 'queued'].includes(S.status.key) && S.busy) watch();
  } catch (err) {
    main.replaceChildren(el('div', { class: 'card' }, emptyState({ iconName: 'alert', title: err.status === 404 ? 'Company not found' : 'Could not load this company', text: err.message,
      action: el('a', { class: 'btn', href: '/' }, 'Back to Today') })));
    main.setAttribute('aria-busy', 'false');
  }
}

// ---------- keyboard: J/K next/prev, E edit, D draft (not while typing)
document.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey || document.querySelector('dialog[open]')) return;
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName);
  if (typing) { if (e.key === 'Escape') document.activeElement.blur(); return; }
  const q = queue(); const i = q.indexOf(companyId);
  if (e.key === 'j' && i >= 0 && q[i + 1]) location.href = `/company/${q[i + 1]}`;
  else if (e.key === 'k' && i > 0) location.href = `/company/${q[i - 1]}`;
  else if (e.key === 'e' && editor && !editor.body.readOnly) { e.preventDefault(); editor.body.focus(); }
  else if (e.key === 'd') { const b = document.getElementById('draft-btn'); if (b) { e.preventDefault(); b.click(); } }
});
window.addEventListener('beforeunload', (e) => { if (dirty) { e.preventDefault(); e.returnValue = ''; } });

skeletonPage();
load();
