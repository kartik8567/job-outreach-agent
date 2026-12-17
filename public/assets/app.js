// Shared front-end helpers (ES module). All text goes in with textContent; nothing uses innerHTML.

// ---------- icons: simple 24px stroke paths, drawn here (no icon font, no emoji)
const ICONS = {
  mail: 'M4 6h16v12H4z M4 7l8 6 8-6',
  eye: 'M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z',
  clock: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z M12 7v5l3 2',
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14z M20 20l-4-4',
  user: 'M12 4a4 4 0 1 0 0 8 4 4 0 0 0 0-8z M4 20c1.5-4 4.5-6 8-6s6.5 2 8 6',
  globe: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z M3 12h18 M12 3c3 3 3 15 0 18 M12 3c-3 3-3 15 0 18',
  alert: 'M12 3l10 18H2z M12 10v4 M12 17.5v.5',
  inbox: 'M3 13l3-8h12l3 8v6H3z M3 13h5l1 3h6l1-3h5',
  send: 'M21 3L3 11l7 3 3 7z M21 3l-11 11',
  reply: 'M10 8L4 13l6 5 M4 13h11a5 5 0 0 1 5 5v1',
  star: 'M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z',
  x: 'M6 6l12 12 M18 6L6 18',
  skip: 'M5 5l10 7-10 7z M19 5v14',
  ban: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z M5.6 5.6l12.8 12.8',
  minus: 'M5 12h14',
  spinner: 'M12 3a9 9 0 1 0 9 9',
  check: 'M5 12l5 5 9-10',
  dot: 'M12 10a2 2 0 1 0 0 4 2 2 0 0 0 0-4z',
  refresh: 'M20 11a8 8 0 1 0-2.3 5.7 M20 4v7h-7',
  download: 'M12 4v11 M7 10l5 5 5-5 M5 20h14',
  file: 'M6 3h8l4 4v14H6z M14 3v4h4 M9 13h6 M9 17h6',
  external: 'M14 4h6v6 M20 4l-9 9 M18 14v6H4V6h6',
  plus: 'M12 5v14 M5 12h14',
  play: 'M7 4l13 8-13 8z',
  key: 'M8 14a4 4 0 1 1 3.5-6 L21 8v3h-2v2h-3l-2.5 0 M8 12v.5',
  calendar: 'M4 6h16v14H4z M4 10h16 M8 3v4 M16 3v4',
  wallet: 'M4 7h15v12H4z M4 7l12-3v3 M15 13h2',
  chevronL: 'M15 5l-7 7 7 7',
  chevronR: 'M9 5l7 7-7 7',
  edit: 'M4 20h4L19 9l-4-4L4 16z M14 6l4 4',
  power: 'M12 3v9 M6.3 6.3a8 8 0 1 0 11.4 0',
  info: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z M12 11v6 M12 7.5v.5',
};

export function icon(name, cls = 'i') {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', `${cls}${name === 'spinner' ? ' spin' : ''}`);
  const p = document.createElementNS(NS, 'path');
  p.setAttribute('d', ICONS[name] || ICONS.dot);
  svg.append(p);
  return svg;
}

// ---------- DOM
export function el(tag, attrs = {}, ...children) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'text') n.textContent = v;
    else if (k === 'class') n.className = v;
    else if (k === 'style') n.style.cssText = v; // CSSOM, allowed under the strict CSP (a style attribute is not)
    else if (k === 'href') n.setAttribute('href', safeUrl(v));
    else if (k.startsWith('on') && typeof v === 'function') n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat(Infinity)) if (c != null && c !== false) n.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return n;
}
export const $ = (sel, root = document) => root.querySelector(sel);
export function safeUrl(u) {
  const s = String(u || '');
  return /^(https?:\/\/|\/|#|mailto:)/i.test(s) ? s : '#';
}
export const extLink = (url, text) => el('a', { href: url, target: '_blank', rel: 'noopener noreferrer' }, text || hostOf(url) || url);
export function hostOf(u) { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } }

// ---------- API
export async function api(method, url, body) {
  let res;
  try {
    res = await fetch(url, {
      method,
      headers: { 'x-requested-with': 'fetch', ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new Error('Could not reach the app. Is it running?');
  }
  if (res.status === 401) { location.href = '/login'; throw new Error('Signed out'); }
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(json.error || `Request failed (${res.status})`), { status: res.status });
  return json;
}

// ---------- formatting
export const usd = (x) => `$${Number(x || 0).toFixed(Number(x || 0) < 1 ? 3 : 2)}`;
export const inr = (x, rate = 88) => `₹${(Number(x || 0) * rate).toFixed(Number(x || 0) * rate < 10 ? 2 : 0)}`;
export const fmtDate = (d) => (d ? new Date(d).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '');
export const fmtTime = (d) => (d ? new Date(d).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' }) : '');
export function rel(d) {
  if (!d) return '';
  const s = (new Date(d).getTime() - Date.now()) / 1000;
  const a = Math.abs(s);
  const r = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
  if (a < 60) return r.format(Math.round(s), 'second');
  if (a < 3600) return r.format(Math.round(s / 60), 'minute');
  if (a < 86400) return r.format(Math.round(s / 3600), 'hour');
  return r.format(Math.round(s / 86400), 'day');
}

// ---------- status pill (same everywhere)
export function statusPill(status, { large = false } = {}) {
  if (!status) return null;
  return el('span', { class: `pill tone-${status.tone} st-${status.key}${large ? ' lg' : ''}`, title: status.detail ? `${status.label}: ${status.detail}` : status.label },
    icon(status.icon), el('span', { class: 'pl', text: status.label }));
}

// Budget / progress bar. The fill animates with transform (GPU), never width.
export function meter(value, max, { title } = {}) {
  const v = Number(value || 0);
  const pct = max > 0 ? Math.min(100, (v / max) * 100) : 0;
  return el('div', { class: `meter${pct >= 100 ? ' bad' : pct >= 80 ? ' warn' : ''}`, role: 'meter', 'aria-valuemin': 0, 'aria-valuemax': max, 'aria-valuenow': v.toFixed(3), title: title || `${pct.toFixed(0)}%` },
    el('span', { style: `--p:${(pct / 100).toFixed(4)}` }));
}

// The page-load reveal plays once, on the first real render; background refreshes swap content without motion.
export function revealOnce(main) {
  if (main.dataset.revealed) return;
  main.dataset.revealed = '1';
  main.classList.add('enter');
  setTimeout(() => main.classList.remove('enter'), 900);
}

// Calls fn at most once per `ms` of quiet (used for live checks while typing).
export function debounce(fn, ms = 120) {
  let t;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}

// ---------- toasts (aria-live)
let toastBox;
export function toast(message, { tone = 'good', action = null, timeout = 5000 } = {}) {
  if (!toastBox) {
    toastBox = el('div', { class: 'toasts', 'aria-live': 'polite', 'aria-atomic': 'false' });
    document.body.append(toastBox);
  }
  const t = el('div', { class: `toast ${tone}`, role: tone === 'bad' ? 'alert' : 'status' },
    icon(tone === 'bad' ? 'alert' : tone === 'info' ? 'info' : 'check'), el('div', { class: 'grow', text: message }));
  // Slides out, then leaves the DOM (the timer is a safety net for when animations are off).
  const close = () => {
    if (t.classList.contains('leaving')) return;
    t.classList.add('leaving');
    t.addEventListener('animationend', () => t.remove(), { once: true });
    setTimeout(() => t.remove(), 400);
  };
  if (action) t.append(el('button', { type: 'button', text: action.label, onclick: () => { close(); action.run(); } }));
  t.append(el('button', { type: 'button', 'aria-label': 'Dismiss', onclick: close }, icon('x')));
  toastBox.append(t);
  if (timeout) setTimeout(close, tone === 'bad' ? timeout * 2 : timeout);
  return t;
}

// ---------- dialogs (native <dialog>, focus handled by the browser)
export function confirmDialog({ title, body, confirm = 'Confirm', danger = false }) {
  return new Promise((resolve) => {
    const d = el('dialog', { 'aria-labelledby': 'dlg-title' });
    const done = (v) => { d.close(); d.remove(); resolve(v); };
    d.append(el('div', { class: 'dlg' },
      el('h2', { id: 'dlg-title', text: title }), body ? el('p', { text: body }) : null,
      el('div', { class: 'row end' },
        el('button', { type: 'button', text: 'Cancel', onclick: () => done(false) }),
        el('button', { type: 'button', class: danger ? 'danger' : 'primary', text: confirm, onclick: () => done(true) }))));
    d.addEventListener('cancel', (e) => { e.preventDefault(); done(false); });
    document.body.append(d);
    d.showModal();
    d.querySelector(danger ? 'button' : 'button.primary').focus();
  });
}

export function formDialog({ title, intro, fields, submit = 'Save', onSubmit }) {
  const d = el('dialog', { 'aria-labelledby': 'fdlg-title' });
  const errors = {};
  const form = el('form', { class: 'dlg', novalidate: true },
    el('h2', { id: 'fdlg-title', text: title }), intro ? el('p', { class: 'muted', text: intro }) : null,
    el('div', { style: 'margin-top:16px' }, fields.map((f) => {
      const input = f.type === 'checkbox'
        ? el('input', { type: 'checkbox', name: f.name, checked: f.value ? true : null })
        : el('input', { type: f.type || 'text', name: f.name, value: f.value || '', placeholder: f.placeholder || '', required: f.required ? true : null, 'aria-describedby': `err-${f.name}` });
      errors[f.name] = el('div', { class: 'field-error', id: `err-${f.name}`, 'aria-live': 'polite' });
      return f.type === 'checkbox'
        ? el('div', { class: 'field' }, el('label', { class: 'switch' }, input, f.label))
        : el('div', { class: 'field' }, el('label', {}, f.label, f.help ? el('span', { class: 'help', text: f.help }) : null, input), errors[f.name]);
    })),
    el('div', { class: 'row end' },
      el('button', { type: 'button', text: 'Cancel', onclick: () => { d.close(); d.remove(); } }),
      el('button', { type: 'submit', class: 'primary', text: submit })));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    for (const k of Object.keys(errors)) { errors[k].textContent = ''; form.elements[k]?.removeAttribute('aria-invalid'); }
    const values = Object.fromEntries(fields.map((f) => [f.name, f.type === 'checkbox' ? form.elements[f.name].checked : form.elements[f.name].value.trim()]));
    let bad = false;
    for (const f of fields) {
      if (f.required && !values[f.name]) { errors[f.name].textContent = `${f.label} is required`; form.elements[f.name].setAttribute('aria-invalid', 'true'); bad = true; }
    }
    if (bad) return;
    const btn = form.querySelector('button[type=submit]');
    await withBusy(btn, 'Saving', async () => {
      try {
        await onSubmit(values);
        d.close(); d.remove();
      } catch (err) {
        const target = fields.find((f) => new RegExp(f.label.split(' ')[0], 'i').test(err.message)) || fields[0];
        errors[target.name].textContent = err.message;
        form.elements[target.name].setAttribute('aria-invalid', 'true');
        form.elements[target.name].focus();
      }
    });
  });
  d.addEventListener('cancel', () => d.remove());
  d.append(form);
  document.body.append(d);
  d.showModal();
  return d;
}

// ---------- busy buttons: one click at a time, spinner + label while working
export async function withBusy(btn, label, fn) {
  if (btn?.dataset.busy) return null;
  const prev = btn ? [...btn.childNodes] : null;
  if (btn) {
    btn.dataset.busy = '1';
    btn.setAttribute('aria-disabled', 'true');
    btn.setAttribute('aria-busy', 'true');
    btn.replaceChildren(icon('spinner'), `${label}...`);
  }
  try {
    return await fn();
  } finally {
    if (btn) {
      delete btn.dataset.busy;
      btn.removeAttribute('aria-disabled');
      btn.removeAttribute('aria-busy');
      btn.replaceChildren(...prev);
    }
  }
}

// Runs an action with a busy button and a toast for the result.
export async function act(btn, label, fn, { ok, fail = 'That did not work' } = {}) {
  try {
    const out = await withBusy(btn, label, fn);
    if (ok) toast(typeof ok === 'function' ? ok(out) : ok);
    return out;
  } catch (err) {
    toast(`${fail}: ${err.message}`, { tone: 'bad' });
    return null;
  }
}

// A button that is disabled with a reason shown on hover and to screen readers.
export function disable(btn, reason) {
  btn.setAttribute('aria-disabled', 'true');
  btn.title = reason;
  btn.dataset.disabledReason = reason;
  btn.addEventListener('click', (e) => {
    if (btn.dataset.disabledReason) { e.preventDefault(); e.stopImmediatePropagation(); toast(btn.dataset.disabledReason, { tone: 'info' }); }
  }, true);
  return btn;
}

export const skeleton = (kind = 'line', n = 1) => Array.from({ length: n }, () => el('div', { class: `skel ${kind}` }));

export function emptyState({ iconName = 'check', title, text, action }) {
  return el('div', { class: 'empty-state' }, icon(iconName), el('div', { class: 't', text: title }), text ? el('p', { text }) : null, action || null);
}

// ---------- page shell
export function header(active) {
  const nav = [['/', 'Today', 'home'], ['/activity', 'Activity', 'activity'], ['/settings', 'Settings', 'settings']];
  const chips = el('div', { class: 'chips', id: 'chips' });
  const bar = el('header', { class: 'topbar' },
    el('a', { href: '/', class: 'brand', 'aria-label': 'Job Outreach home' }, el('span', { class: 'mark' }, icon('send')), el('span', { class: 'word', text: 'Job Outreach' })),
    el('nav', { class: 'nav', 'aria-label': 'Main' }, nav.map(([href, label, key]) => el('a', { href, 'aria-current': key === active ? 'page' : null, text: label }))),
    el('div', { class: 'spacer' }), chips,
    el('button', { class: 'ghost small', type: 'button', text: 'Sign out', onclick: async () => { await api('POST', '/api/logout').catch(() => {}); location.href = '/login'; } }));
  document.body.prepend(bar);
  return chips;
}

export function modeChips(box, { mode, gmail }) {
  if (!box) return;
  box.replaceChildren(
    mode === 'mock' ? el('span', { class: 'pill tone-warn', title: 'No API key: everything is simulated, nothing real is called' }, icon('info'), 'Demo mode') : el('span', { class: 'pill tone-good', title: 'Real Claude API calls' }, el('span', { class: 'dot good' }), 'Live'),
    gmail?.connected ? el('span', { class: 'pill tone-neutral', title: `Drafts go to ${gmail.email}` }, icon('mail'), el('span', { class: 'pl', text: gmail.email || 'Gmail' })) : el('a', { class: 'pill tone-warn', href: '/settings#gmail' }, icon('mail'), 'Gmail not connected'),
  );
}

// Polls fn every `ms` until it returns truthy or the time runs out.
export async function pollUntil(fn, { ms = 2000, max = 180_000 } = {}) {
  const end = Date.now() + max;
  while (Date.now() < end) {
    const v = await fn().catch(() => null);
    if (v) return v;
    await new Promise((r) => setTimeout(r, ms));
  }
  return null;
}
