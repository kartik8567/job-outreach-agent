// Review queue: one email at a time with its tailored resume and why the company was chosen.
// Send (one click, then the next email), Save & next, Skip (with undo), Edit inline. Keys: S send, N next, E edit, K skip.
// Each send is its own click; there is no bulk send.
import { el, icon, api, header, modeChips, skeleton, emptyState, badge, act, toast, disable, fmtTime, fmtDate, usd, inr, statusPill, fixControls, freeFixMessage, STALE_DRAFT_TEXT } from './app.js?v=20261219c';

const chips = header('review');
const main = document.getElementById('main');
let queue = [];
let send = {};
let pos = 0;
let D = null;
let editing = false;
let busy = false;
const sentHere = new Map(); // emailId -> { company, to, state, error, at }
let pollTimer = null;

const current = () => queue[pos] || null;
const email = () => D?.emails.find((e) => e.id === current()?.id) || null;

async function loadQueue() {
  const q = await api('GET', '/api/review/queue');
  queue = q.queue;
  send = q.send;
  return q;
}

function progress() {
  const left = queue.length - pos;
  return el('div', { class: 'review-progress d-flex flex-wrap align-items-center gap-2 mb-3' },
    el('span', { class: 'fw-medium', text: `${Math.max(0, left)} of ${queue.length} left` }), el('span', { class: 'text-secondary', text: '·' }),
    el('span', { text: `${send.sentToday} sent today` }), el('span', { class: 'text-secondary', text: '·' }),
    el('span', { text: `${send.left} send${send.left === 1 ? '' : 's'} left` }),
    send.paused ? badge('red', 'Sending paused', { iconName: 'alert' }) : null,
    el('span', { class: 'ms-auto small text-secondary d-none d-md-inline' }, kbd('S'), ' send ', kbd('N'), ' save & next ', kbd('E'), ' edit ', kbd('K'), ' skip'));
}
const kbd = (k) => el('kbd', { text: k });

function sentStrip() {
  if (!sentHere.size) return null;
  return el('div', { class: 'card mb-3' }, el('div', { class: 'card-body py-2 d-flex flex-wrap gap-3 small' },
    [...sentHere.entries()].slice(-6).map(([id, s]) => el('span', { class: 'd-inline-flex align-items-center gap-1' },
      s.state === 'sent' ? badge('green', 'Sent', { iconName: 'check' })
        : s.state === 'queued' ? badge('yellow', `Queued ${fmtTime(s.at)}`, { iconName: 'clock' })
          : s.state === 'sending' ? badge('blue', 'Sending', { iconName: 'send' })
            : badge('red', 'Failed', { iconName: 'alert', title: s.error || '' }),
      el('span', { text: s.company }),
      s.state === 'failed' ? [el('span', { class: 'text-danger', text: s.error || 'Send failed' }),
        el('button', { type: 'button', class: 'btn btn-sm', onclick: (e) => retry(e.currentTarget, id) }, icon('refresh'), 'Retry')] : null))));
}

function whyCard() {
  const c = D.company;
  const b = D.research?.brief;
  const e = email();
  const icp = c.icp;
  const proof = e?.proof;
  return el('div', { class: 'card mb-3' }, el('div', { class: 'card-header' }, el('h2', { class: 'card-title', text: 'Why this company' })),
    el('div', { class: 'card-body small' },
      el('div', { class: 'd-flex flex-wrap gap-2 mb-2' },
        icp?.total != null ? badge(icp.pass ? 'green' : 'yellow', `Fit ${icp.total}/100`, { iconName: 'target' }) : null,
        c.track === 'funded' ? badge('azure', 'Found via funding news', { iconName: 'coin' }) : badge('secondary', 'Job post', { iconName: 'briefcase' }),
        e?.angle ? badge('secondary', e.angle === 'gap' ? 'Angle: question' : 'Angle: pattern', { iconName: 'sparkles' }) : null),
      b?.what_they_build?.text ? el('p', { class: 'mb-2' }, el('strong', { text: 'What they build: ' }), b.what_they_build.text) : null,
      proof?.reason ? el('p', { class: 'mb-2' }, el('strong', { text: 'Main example: ' }), proof.reason) : null,
      icp?.parts ? el('ul', { class: 'mb-0 ps-3' }, icp.parts.map((p) => el('li', { text: `${p.label} ${p.points}/${p.max}: ${(p.reasons || []).slice(0, 2).join('; ')}` }))) : null,
      el('a', { class: 'd-inline-block mt-2', href: `/company/${c.id}`, text: 'Open the full company page' })));
}

// ---------- answers to their replies: their message on the left, the draft on the right
const replyOf = (e) => (e?.reply_id ? (D.replies || []).find((r) => r.id === e.reply_id) || null : null);

function theirCard(r) {
  return el('div', { class: 'card mb-3 their-message' },
    el('div', { class: 'card-header flex-wrap gap-2' },
      el('div', {}, el('h2', { class: 'card-title mb-0', text: 'Their message' }),
        el('div', { class: 'small text-secondary', text: `From ${r.from_name ? `${r.from_name} <${r.from_email}>` : r.from_email} · ${fmtDate(r.received_at)}` })),
      r.kind_label ? el('span', { class: 'ms-auto' }, badge('teal', r.kind_label, { iconName: 'reply' })) : null),
    el('div', { class: 'card-body' },
      r.summary ? el('p', { class: 'small text-secondary mb-2', text: r.summary }) : null,
      el('div', { class: 'email-text', style: 'white-space:pre-wrap', text: r.body }),
      (r.questions || []).length ? el('div', { class: 'mt-3 small' }, el('div', { class: 'fw-medium mb-1', text: 'They asked' }),
        el('ul', { class: 'mb-0 ps-3' }, r.questions.map((q) => el('li', { text: q })))) : null));
}

// The rule ticks for an answer: writing rules, the fact check, and the parts only Kartik can fill in.
function replyTicks(e) {
  const tick = (ok, text) => el('li', { class: ok ? 'text-success' : 'text-danger' }, icon(ok ? 'check' : 'alert'), ' ', text);
  const rules = e.rules?.issues || [];
  const facts = (e.checker?.issues || []);
  const blanks = (e.body.match(/\[\s*fill in\b[^\]]*\]/gi) || []);
  return el('ul', { class: 'list-unstyled small mb-0 mt-3 reply-ticks' },
    tick(!rules.length, rules.length ? `Writing rules: ${rules.map((i) => i.detail).join('; ')}` : 'Writing rules pass (length, tone, no long dashes, no funding talk)'),
    tick(!facts.length && e.checker?.passed !== false, facts.length ? `Facts to check: ${facts.slice(0, 3).map((i) => i.detail).join('; ')}` : 'Facts match your resume, their message and the research'),
    tick(!blanks.length, blanks.length ? `Fill in before sending: ${blanks.join(', ')}` : 'Nothing left to fill in'));
}

async function regenerate(btn) {
  const e = email();
  const r = replyOf(e);
  if (!r) return;
  const cost = D.replyRedraftUsd || 0;
  if (!confirm(`Write a new draft with AI? This costs about ${inr(cost, D.usd_to_inr)} (${usd(cost)}). Your edits to this draft are replaced.`)) return;
  const out = await act(btn, 'Writing', () => api('POST', `/api/replies/${r.id}/regenerate`), { ok: (o) => (o.needsReview ? 'New draft ready; check the flagged parts' : 'New draft ready') });
  if (out) await show(pos);
}

function emailCard() {
  const e = email();
  const v = D.send?.[e.id] || {};
  const inGmail = e.status === 'drafted';
  const answer = e.kind === 'reply';
  const subject = el('input', { class: 'form-control mb-2', value: e.subject, 'aria-label': 'Subject', id: 'rv-subject' });
  const body = el('textarea', { class: 'form-control font-monospace', rows: 16, 'aria-label': 'Email body', id: 'rv-body' });
  body.value = e.body;
  const view = editing
    ? el('div', {}, subject, body)
    : el('div', {}, el('div', { class: 'fw-bold mb-2', text: e.subject }), el('div', { class: 'email-text', style: 'white-space:pre-wrap', text: e.body }));
  const sendBtn = el('button', { type: 'button', class: 'btn btn-primary', id: 'rv-send', onclick: (ev) => doSend(ev.currentTarget) }, icon('send'), `Send to ${e.to_email || 'no contact'}`);
  const blocked = !v.can && !['queued', 'sending'].includes(v.state);
  if (blocked) disable(sendBtn, v.reason || 'Cannot send right now');
  const fix = [];
  if (blocked) fix.push(...fixControls(v.fix, { mock: D.mode === 'mock', onFree: (b) => freeFix(b), onPaid: (b) => paidFix(b) }));
  if (blocked && v.code === 'needs_review') fix.push(el('button', { type: 'button', class: 'btn', onclick: (ev) => markChecked(ev.currentTarget) }, icon('check'), 'I checked it'));
  const flagged = [...(e.checker?.issues || []).map((i) => i.detail), ...(v.code === 'rules' ? v.issues || [] : [])];
  return el('div', { class: 'card mb-3' },
    el('div', { class: 'card-header flex-wrap gap-2' },
      el('div', {}, el('h2', { class: 'card-title mb-0', text: answer ? `Your answer to ${D.company.name}` : D.company.name }), el('div', { class: 'small text-secondary', text: `To ${e.to_email || 'no contact yet'}${answer ? ' · in the same Gmail conversation' : ''}` })),
      el('div', { class: 'ms-auto d-flex gap-2 align-items-center' }, statusPill(D.company.status || null), e.stale_gmail_draft ? badge('yellow', STALE_DRAFT_TEXT, { iconName: 'alert', title: 'The app never edits or deletes Gmail drafts; delete the old one in Gmail' }) : null)),
    el('div', { class: 'card-body' }, view,
      answer ? replyTicks(e) : null,
      inGmail ? el('p', { class: 'small text-secondary mt-2 mb-0', text: 'Already saved as a draft in your Gmail. Send sends it as it is there, with any edits you made in Gmail.' }) : null,
      blocked ? el('div', { class: 'alert alert-warning mt-3 mb-0' }, el('div', { class: 'fw-medium', text: v.reason || 'Cannot send yet' }),
        v.code === 'paused' ? el('a', { class: 'btn btn-sm mt-2', href: '/settings#sending' }, 'Open Settings to resume') : null,
        flagged.length ? el('ul', { class: 'mb-0 mt-1 small' }, flagged.slice(0, 6).map((t) => el('li', { text: t }))) : null) : null),
    el('div', { class: 'card-footer d-flex flex-wrap gap-2' },
      sendBtn, ...fix,
      answer ? el('button', { type: 'button', class: 'btn', onclick: (ev) => regenerate(ev.currentTarget), title: 'Write a new draft with AI (paid)' }, icon('refresh'), `Regenerate (~${inr(D.replyRedraftUsd || 0, D.usd_to_inr)})`) : null,
      el('button', { type: 'button', class: 'btn', onclick: (ev) => saveNext(ev.currentTarget) }, icon('check'), editing ? 'Save & next' : 'Looks good, next'),
      inGmail ? el('a', { class: 'btn', href: 'https://mail.google.com/mail/u/0/#drafts', target: '_blank', rel: 'noopener noreferrer', title: 'Already a Gmail draft: edit it in Gmail. Send sends it as it is there.' }, icon('external'), 'Edit in Gmail')
        : el('button', { type: 'button', class: 'btn', onclick: () => toggleEdit() }, icon('edit'), editing ? 'Stop editing' : 'Edit'),
      el('span', { class: 'ms-auto' }),
      answer ? null : el('button', { type: 'button', class: 'btn btn-ghost-danger', onclick: (ev) => skip(ev.currentTarget) }, icon('skip'), 'Skip')));
}

async function resumeCard(cid) {
  const box = el('div', { class: 'card mb-3' }, el('div', { class: 'card-header' }, el('h2', { class: 'card-title', text: 'Resume attached' })), el('div', { class: 'card-body' }, skeleton('line', 3)));
  api('GET', `/api/companies/${cid}/resume`).then((r) => {
    const body = !r.available ? el('p', { class: 'text-secondary mb-0', text: r.error || 'Base resume not found' })
      : el('div', {}, el('iframe', { class: 'resume-frame', title: 'Resume preview', src: `${r.previewUrl}?t=${Date.now()}`, sandbox: '', loading: 'lazy' }),
        el('p', { class: 'small text-secondary mt-2 mb-0', text: r.using === 'tailored' && r.row?.built ? `Tailored: ${r.row.file_name}` : 'Your base resume' }));
    box.lastChild.replaceChildren(body);
  }).catch((err) => box.lastChild.replaceChildren(el('p', { class: 'text-secondary mb-0', text: `Could not load the resume: ${err.message}` })));
  return box;
}

function doneState() {
  return el('div', { class: 'card' }, emptyState({ iconName: 'checks', title: 'All caught up',
    text: `Nothing left to review. ${send.sentToday} sent today, ${send.left} send${send.left === 1 ? '' : 's'} left.`,
    action: el('div', { class: 'btn-list justify-content-center' }, el('a', { class: 'btn btn-primary', href: '/emails#ready' }, 'See ready emails'), el('a', { class: 'btn', href: '/' }, 'Back to Today')) }));
}

async function render() {
  const c = current();
  if (!c) {
    main.replaceChildren(progress(), sentStrip() || '', doneState());
    return;
  }
  if (location.hash !== `#${c.id}`) history.replaceState(null, '', `#${c.id}`);
  const r = replyOf(email());
  if (r) {
    main.replaceChildren(progress(), sentStrip() || '',
      el('div', { class: 'row g-3' },
        el('div', { class: 'col-lg-5' }, theirCard(r)),
        el('div', { class: 'col-lg-7' }, emailCard())));
    if (editing) document.getElementById('rv-body')?.focus();
    return;
  }
  const resume = await resumeCard(D.company.id);
  main.replaceChildren(progress(), sentStrip() || '',
    el('div', { class: 'row g-3' },
      el('div', { class: 'col-lg-7' }, emailCard(), whyCard()),
      el('div', { class: 'col-lg-5' }, resume)));
  if (editing) document.getElementById('rv-body')?.focus();
}

async function show(i) {
  pos = Math.max(0, i);
  editing = false;
  const c = current();
  if (c) D = await api('GET', `/api/companies/${c.company_id}`);
  await render();
}

async function advance() {
  const was = current()?.id;
  await loadQueue();
  const i = queue.findIndex((q) => q.id === was);
  // The handled email has left the queue (sent, skipped or ready): the same index is now the next one.
  await show(i >= 0 ? i + 1 : pos);
}

function toggleEdit() {
  if (email()?.status === 'drafted') { toast('This one is already a Gmail draft. Edit it in Gmail.', { tone: 'info' }); return; }
  editing = !editing; render();
}

async function saveIfEdited() {
  if (!editing) return true;
  const e = email();
  const subject = document.getElementById('rv-subject').value.trim();
  const body = document.getElementById('rv-body').value.trim();
  if (subject === e.subject && body === e.body.trim()) return true;
  await api('PUT', `/api/emails/${e.id}`, { subject, body });
  return true;
}

async function doSend(btn) {
  if (busy || btn.dataset.disabledReason) return;
  const e = email();
  busy = true;
  try {
    const out = await act(btn, 'Sending', async () => { await saveIfEdited(); return api('POST', `/api/emails/${e.id}/send`); },
      { ok: (o) => (o.queued ? `Queued: sends at ${fmtTime(o.at)}` : `Sent to ${e.to_email}`), fail: 'Not sent' });
    if (out) {
      sentHere.set(e.id, { company: D.company.name, to: e.to_email, state: out.queued ? 'queued' : out.sent ? 'sent' : 'sending', at: out.at || null });
      poll();
      await advance();
    }
  } finally { busy = false; }
}

async function saveNext(btn) {
  if (busy) return;
  busy = true;
  try {
    const e = email();
    const out = await act(btn, 'Saving', async () => { await saveIfEdited(); return api('POST', `/api/emails/${e.id}/ready`); }, { ok: 'Saved. Moved to Ready' });
    if (out) await advance();
  } finally { busy = false; }
}

async function skip(btn) {
  if (busy) return;
  busy = true;
  try {
    const c = current();
    const out = await act(btn, 'Skipping', () => api('POST', `/api/companies/${c.company_id}/skip`));
    if (out) {
      toast(`Skipped ${c.company}`, { tone: 'info', timeout: 8000, action: { label: 'Undo', run: () => undoSkip(c) } });
      await advance();
    }
  } finally { busy = false; }
}

async function undoSkip(c) {
  try {
    await api('POST', `/api/companies/${c.company_id}/unskip`);
    await loadQueue();
    const i = queue.findIndex((q) => q.id === c.id);
    toast(`${c.company} is back in the queue`);
    await show(i >= 0 ? i : pos);
  } catch (err) { toast(`Could not undo: ${err.message}`, { tone: 'bad' }); }
}

async function freeFix(btn) {
  const e = email();
  const out = await act(btn, 'Fixing', () => api('POST', `/api/emails/${e.id}/autofix`), { ok: (o) => freeFixMessage(o) });
  if (out) await show(pos);
}
async function paidFix(btn) {
  const e = email();
  const out = await act(btn, 'Rewriting', () => api('POST', `/api/emails/${e.id}/rewrite`), { ok: (o) => (o.email?.needs_review ? 'Rewritten; one thing still needs your check' : 'Rewritten') });
  if (out) await show(pos);
}

async function markChecked(btn) {
  const e = email();
  const out = await act(btn, 'Saving', () => api('POST', `/api/emails/${e.id}/reviewed`), { ok: 'Marked as checked' });
  if (out) await show(pos);
}

async function retry(btn, id) {
  const out = await act(btn, 'Sending', () => api('POST', `/api/emails/${id}/send`), { ok: (o) => (o.queued ? `Queued: sends at ${fmtTime(o.at)}` : 'Sent'), fail: 'Not sent' });
  if (out) { sentHere.set(id, { ...sentHere.get(id), state: out.queued ? 'queued' : 'sent', at: out.at || null, error: null }); poll(); render(); }
}

// Live: queued and sending emails are polled until they are sent or fail.
function poll() {
  clearTimeout(pollTimer);
  const open = [...sentHere.entries()].filter(([, s]) => ['queued', 'sending'].includes(s.state)).map(([id]) => id);
  if (!open.length) return;
  pollTimer = setTimeout(async () => {
    try {
      const { states } = await api('GET', `/api/emails/state?ids=${open.join(',')}`);
      let changed = false;
      for (const id of open) {
        const s = states[id];
        if (!s) continue;
        const state = s.status === 'sent' || s.send_state === 'sent' ? 'sent' : s.send_state === 'failed' ? 'failed' : s.send_state || 'queued';
        const prev = sentHere.get(id);
        if (prev.state !== state) {
          changed = true;
          sentHere.set(id, { ...prev, state, error: s.send_error, at: s.send_scheduled_at });
          if (state === 'sent') toast(`Sent to ${prev.to}`);
          if (state === 'failed') toast(`Sending to ${prev.to} failed: ${s.send_error || 'unknown error'}`, { tone: 'bad' });
        }
      }
      if (changed) { const q = await api('GET', '/api/review/queue'); send = q.send; render(); }
    } catch { /* try again next tick */ }
    poll();
  }, 4000);
}

document.addEventListener('keydown', (ev) => {
  if (ev.ctrlKey || ev.metaKey || ev.altKey || !current()) return;
  const typing = /^(input|textarea|select)$/i.test(ev.target.tagName);
  if (typing) { if (ev.key === 'Escape') { ev.target.blur(); } return; }
  const k = ev.key.toLowerCase();
  if (k === 's') { ev.preventDefault(); document.getElementById('rv-send')?.click(); }
  else if (k === 'n') { ev.preventDefault(); saveNext(document.createElement('button')); }
  else if (k === 'e') { ev.preventDefault(); toggleEdit(); }
  else if (k === 'k' && email()?.kind !== 'reply') { ev.preventDefault(); skip(document.createElement('button')); }
});

async function start() {
  main.replaceChildren(el('div', { class: 'card card-body' }, skeleton('line', 8)));
  try {
    const [h] = await Promise.all([api('GET', '/api/home'), loadQueue()]);
    modeChips(chips, h);
    const want = Number(location.hash.slice(1));
    const i = want ? queue.findIndex((q) => q.id === want) : 0;
    await show(i >= 0 ? i : 0);
  } catch (err) {
    main.replaceChildren(el('div', { class: 'card' }, emptyState({ iconName: 'alert', title: 'Could not load the review queue', text: err.message })));
  }
  main.setAttribute('aria-busy', 'false');
}

start();
