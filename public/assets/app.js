// Shared front-end helpers (ES module). All text goes in with textContent; nothing uses innerHTML.

// ---------- icons: Tabler Icons 3.59 outline paths (MIT, see /vendor/tabler/LICENSE-icons), drawn here: no icon font, no emoji
const ICONS = {
  mail: 'M3 7a2 2 0 0 1 2 -2h14a2 2 0 0 1 2 2v10a2 2 0 0 1 -2 2h-14a2 2 0 0 1 -2 -2v-10 M3 7l9 6l9 -6',
  eye: 'M10 12a2 2 0 1 0 4 0a2 2 0 0 0 -4 0 M21 12c-2.4 4 -5.4 6 -9 6c-3.6 0 -6.6 -2 -9 -6c2.4 -4 5.4 -6 9 -6c3.6 0 6.6 2 9 6',
  clock: 'M3 12a9 9 0 1 0 18 0a9 9 0 0 0 -18 0 M12 7v5l3 3',
  search: 'M3 10a7 7 0 1 0 14 0a7 7 0 1 0 -14 0 M21 21l-6 -6',
  user: 'M8 7a4 4 0 1 0 8 0a4 4 0 0 0 -8 0 M6 21v-2a4 4 0 0 1 4 -4h4a4 4 0 0 1 4 4v2',
  globe: 'M3 12a9 9 0 1 0 18 0a9 9 0 0 0 -18 0 M3.6 9h16.8 M3.6 15h16.8 M11.5 3a17 17 0 0 0 0 18 M12.5 3a17 17 0 0 1 0 18',
  alert: 'M12 9v4 M10.363 3.591l-8.106 13.534a1.914 1.914 0 0 0 1.636 2.871h16.214a1.914 1.914 0 0 0 1.636 -2.87l-8.106 -13.536a1.914 1.914 0 0 0 -3.274 0 M12 16h.01',
  inbox: 'M4 6a2 2 0 0 1 2 -2h12a2 2 0 0 1 2 2v12a2 2 0 0 1 -2 2h-12a2 2 0 0 1 -2 -2l0 -12 M4 13h3l3 3h4l3 -3h3',
  send: 'M10 14l11 -11 M21 3l-6.5 18a.55 .55 0 0 1 -1 0l-3.5 -7l-7 -3.5a.55 .55 0 0 1 0 -1l18 -6.5',
  reply: 'M9 14l-4 -4l4 -4 M5 10h11a4 4 0 1 1 0 8h-1',
  star: 'M12 17.75l-6.172 3.245l1.179 -6.873l-5 -4.867l6.9 -1l3.086 -6.253l3.086 6.253l6.9 1l-5 4.867l1.179 6.873l-6.158 -3.245',
  x: 'M18 6l-12 12 M6 6l12 12',
  skip: 'M4 5v14l12 -7l-12 -7 M20 5l0 14',
  ban: 'M3 12a9 9 0 1 0 18 0a9 9 0 1 0 -18 0 M5.7 5.7l12.6 12.6',
  minus: 'M5 12l14 0',
  spinner: 'M12 3a9 9 0 1 0 9 9',
  check: 'M5 12l5 5l10 -10',
  dot: 'M8 12a4 4 0 1 0 8 0a4 4 0 1 0 -8 0',
  refresh: 'M20 11a8.1 8.1 0 0 0 -15.5 -2m-.5 -4v4h4 M4 13a8.1 8.1 0 0 0 15.5 2m.5 4v-4h-4',
  download: 'M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2 -2v-2 M7 11l5 5l5 -5 M12 4l0 12',
  file: 'M14 3v4a1 1 0 0 0 1 1h4 M17 21h-10a2 2 0 0 1 -2 -2v-14a2 2 0 0 1 2 -2h7l5 5v11a2 2 0 0 1 -2 2 M9 9l1 0 M9 13l6 0 M9 17l6 0',
  external: 'M12 6h-6a2 2 0 0 0 -2 2v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2 -2v-6 M11 13l9 -9 M15 4h5v5',
  plus: 'M12 5l0 14 M5 12l14 0',
  play: 'M7 4v16l13 -8l-13 -8',
  key: 'M16.555 3.843l3.602 3.602a2.877 2.877 0 0 1 0 4.069l-2.643 2.643a2.877 2.877 0 0 1 -4.069 0l-.301 -.301l-6.558 6.558a2 2 0 0 1 -1.239 .578l-.175 .008h-1.172a1 1 0 0 1 -.993 -.883l-.007 -.117v-1.172a2 2 0 0 1 .467 -1.284l.119 -.13l.414 -.414h2v-2h2v-2l2.144 -2.144l-.301 -.301a2.877 2.877 0 0 1 0 -4.069l2.643 -2.643a2.877 2.877 0 0 1 4.069 0 M15 9h.01',
  calendar: 'M4 7a2 2 0 0 1 2 -2h12a2 2 0 0 1 2 2v12a2 2 0 0 1 -2 2h-12a2 2 0 0 1 -2 -2v-12 M16 3v4 M8 3v4 M4 11h16',
  wallet: 'M17 8v-3a1 1 0 0 0 -1 -1h-10a2 2 0 0 0 0 4h12a1 1 0 0 1 1 1v3m0 4v3a1 1 0 0 1 -1 1h-12a2 2 0 0 1 -2 -2v-12 M20 12v4h-4a2 2 0 0 1 0 -4h4',
  chevronL: 'M15 6l-6 6l6 6',
  chevronR: 'M9 6l6 6l-6 6',
  edit: 'M7 7h-1a2 2 0 0 0 -2 2v9a2 2 0 0 0 2 2h9a2 2 0 0 0 2 -2v-1 M20.385 6.585a2.1 2.1 0 0 0 -2.97 -2.97l-8.415 8.385v3h3l8.385 -8.415 M16 5l3 3',
  power: 'M7 6a7.75 7.75 0 1 0 10 0 M12 4l0 8',
  info: 'M3 12a9 9 0 1 0 18 0a9 9 0 0 0 -18 0 M12 9h.01 M11 12h1v4h1',
  home: 'M5 12l-2 0l9 -9l9 9l-2 0 M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2 -2v-7 M9 21v-6a2 2 0 0 1 2 -2h2a2 2 0 0 1 2 2v6',
  activity: 'M3 12h4l3 8l4 -16l3 8h4',
  settings: 'M10.325 4.317c.426 -1.756 2.924 -1.756 3.35 0a1.724 1.724 0 0 0 2.573 1.066c1.543 -.94 3.31 .826 2.37 2.37a1.724 1.724 0 0 0 1.065 2.572c1.756 .426 1.756 2.924 0 3.35a1.724 1.724 0 0 0 -1.066 2.573c.94 1.543 -.826 3.31 -2.37 2.37a1.724 1.724 0 0 0 -2.572 1.065c-.426 1.756 -2.924 1.756 -3.35 0a1.724 1.724 0 0 0 -2.573 -1.066c-1.543 .94 -3.31 -.826 -2.37 -2.37a1.724 1.724 0 0 0 -1.065 -2.572c-1.756 -.426 -1.756 -2.924 0 -3.35a1.724 1.724 0 0 0 1.066 -2.573c-.94 -1.543 .826 -3.31 2.37 -2.37c1 .608 2.296 .07 2.572 -1.065 M9 12a3 3 0 1 0 6 0a3 3 0 0 0 -6 0',
  logout: 'M14 8v-2a2 2 0 0 0 -2 -2h-7a2 2 0 0 0 -2 2v12a2 2 0 0 0 2 2h7a2 2 0 0 0 2 -2v-2 M9 12h12l-3 -3 M18 15l3 -3',
  briefcase: 'M3 9a2 2 0 0 1 2 -2h14a2 2 0 0 1 2 2v9a2 2 0 0 1 -2 2h-14a2 2 0 0 1 -2 -2l0 -9 M8 7v-2a2 2 0 0 1 2 -2h4a2 2 0 0 1 2 2v2 M12 12l0 .01 M3 13a20 20 0 0 0 18 0',
  coin: 'M3 12a9 9 0 1 0 18 0a9 9 0 1 0 -18 0 M14.8 9a2 2 0 0 0 -1.8 -1h-2a2 2 0 1 0 0 4h2a2 2 0 1 1 0 4h-2a2 2 0 0 1 -1.8 -1 M12 7v10',
  layout: 'M4 4l6 0 M14 4l6 0 M4 10a2 2 0 0 1 2 -2h2a2 2 0 0 1 2 2v8a2 2 0 0 1 -2 2h-2a2 2 0 0 1 -2 -2l0 -8 M14 10a2 2 0 0 1 2 -2h2a2 2 0 0 1 2 2v2a2 2 0 0 1 -2 2h-2a2 2 0 0 1 -2 -2l0 -2',
  checks: 'M3.5 5.5l1.5 1.5l2.5 -2.5 M3.5 11.5l1.5 1.5l2.5 -2.5 M3.5 17.5l1.5 1.5l2.5 -2.5 M11 6l9 0 M11 12l9 0 M11 18l9 0',
  building: 'M3 21l18 0 M9 8l1 0 M9 12l1 0 M9 16l1 0 M14 8l1 0 M14 12l1 0 M14 16l1 0 M5 21v-16a2 2 0 0 1 2 -2h10a2 2 0 0 1 2 2v16',
  link: 'M9 15l6 -6 M11 6l.463 -.536a5 5 0 0 1 7.071 7.072l-.534 .464 M13 18l-.397 .534a5.068 5.068 0 0 1 -7.127 0a4.972 4.972 0 0 1 0 -7.071l.524 -.463',
  message: 'M8 9h8 M8 13h6 M18 4a3 3 0 0 1 3 3v8a3 3 0 0 1 -3 3h-5l-5 3v-3h-2a3 3 0 0 1 -3 -3v-8a3 3 0 0 1 3 -3h12',
  robot: 'M5 6a1 1 0 0 1 1 -1h12a1 1 0 0 1 1 1v12a1 1 0 0 1 -1 1h-12a1 1 0 0 1 -1 -1l0 -12 M9 9h6v6h-6l0 -6 M3 10h2 M3 14h2 M10 3v2 M14 3v2 M21 10h-2 M21 14h-2 M14 21v-2 M10 21v-2',
  flask: 'M9 3l6 0 M10 9l4 0 M10 3v6l-4 11a.7 .7 0 0 0 .5 1h11a.7 .7 0 0 0 .5 -1l-4 -11v-6',
  bell: 'M10 5a2 2 0 1 1 4 0a7 7 0 0 1 4 6v3a4 4 0 0 0 2 3h-16a4 4 0 0 0 2 -3v-3a7 7 0 0 1 4 -6 M9 17v1a3 3 0 0 0 6 0v-1',
  circleCheck: 'M3 12a9 9 0 1 0 18 0a9 9 0 1 0 -18 0 M9 12l2 2l4 -4',
  circleX: 'M3 12a9 9 0 1 0 18 0a9 9 0 1 0 -18 0 M10 10l4 4m0 -4l-4 4',
  mailOpened: 'M3 9l9 6l9 -6l-9 -6l-9 6 M21 9v10a2 2 0 0 1 -2 2h-14a2 2 0 0 1 -2 -2v-10 M3 19l6 -6 M15 13l6 6',
  target: 'M11 12a1 1 0 1 0 2 0a1 1 0 1 0 -2 0 M12 7a5 5 0 1 0 5 5 M13 3.055a9 9 0 1 0 7.941 7.945 M15 6v3h3l3 -3h-3v-3l-3 3 M15 9l-3 3',
  currency: 'M18 5h-11h3a4 4 0 0 1 0 8h-3l6 6 M7 9l11 0',
  history: 'M12 8l0 4l2 2 M3.05 11a9 9 0 1 1 .5 4m-.5 5v-5h5',
  sparkles: 'M16 18a2 2 0 0 1 2 2a2 2 0 0 1 2 -2a2 2 0 0 1 -2 -2a2 2 0 0 1 -2 2m0 -12a2 2 0 0 1 2 2a2 2 0 0 1 2 -2a2 2 0 0 1 -2 -2a2 2 0 0 1 -2 2m-7 12a6 6 0 0 1 6 -6a6 6 0 0 1 -6 -6a6 6 0 0 1 -6 6a6 6 0 0 1 6 6',

};


export function icon(name, cls = 'icon') {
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
  if (res.status === 401) {
    // Session expired: sign in again and come back to this page.
    const here = location.pathname + location.search + location.hash;
    location.href = `/login?expired=1${here !== '/' ? `&next=${encodeURIComponent(here)}` : ''}`;
    throw new Error('Signed out');
  }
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

// ---------- status colours: one per status, the same everywhere (Tabler colour names)
// waiting amber, ready blue, drafted violet, sent green, replied/interview teal, error red, closed grey
const STATUS_COLOR = {
  queued: 'secondary', needs_website: 'yellow', check: 'yellow',
  working: 'blue', ready: 'blue', followup: 'blue',
  drafted: 'purple', followup_drafted: 'purple',
  waiting: 'green',
  replied: 'teal', interview: 'teal',
  error: 'red',
  researched: 'secondary', contact: 'secondary', no_contact: 'secondary', skipped: 'secondary', suppressed: 'secondary', rejected: 'secondary',
};
const TONE_COLOR = { neutral: 'secondary', muted: 'secondary', progress: 'purple', accent: 'blue', warn: 'yellow', good: 'green', bad: 'red', info: 'blue' };
export const statusColor = (key, tone) => STATUS_COLOR[key] || TONE_COLOR[tone] || 'secondary';
export const toneColor = (tone) => TONE_COLOR[tone] || 'secondary';

// A Tabler "-lt" badge (light fill, readable text in both themes).
export function badge(color, text, { iconName, title, cls = '' } = {}) {
  return el('span', { class: `badge bg-${color}-lt ${cls}`.trim(), title: title || null }, iconName ? icon(iconName) : null, el('span', { class: 'pl', text }));
}

// ---------- status badge (same everywhere)
export function statusPill(status, { large = false } = {}) {
  if (!status) return null;
  return el('span', { class: `badge bg-${statusColor(status.key, status.tone)}-lt st-${status.key}${large ? ' badge-lg' : ''}`, title: status.detail ? `${status.label}: ${status.detail}` : status.label },
    icon(status.icon), el('span', { class: 'pl', text: status.label }));
}

// Which list a company came from: a job post, or a recent funding round (no job post). Outline badges, so they never read as a status.
export function trackPill(track) {
  return track === 'funded'
    ? el('span', { class: 'badge badge-outline text-azure', title: 'Recently funded startup. The email congratulates them on the round; it does not mention a job post.' }, icon('coin'), 'Funded')
    : el('span', { class: 'badge badge-outline text-secondary', title: 'Found through a job post' }, icon('briefcase'), 'Job');
}

// Tabler status line with a dot (worker running, live mode).
export function statusDot(color, text, { animated = false, title } = {}) {
  return el('span', { class: `status status-${color}`, title: title || null }, el('span', { class: `status-dot${animated ? ' status-dot-animated' : ''}` }), el('span', { class: 'pl', text }));
}

// Budget / progress bar (Tabler progress). The fill animates with transform (GPU), never width.
export function meter(value, max, { title } = {}) {
  const v = Number(value || 0);
  const pct = max > 0 ? Math.min(100, (v / max) * 100) : 0;
  const bar = el('div', { class: `progress-bar${pct >= 100 ? ' bg-red' : pct >= 80 ? ' bg-yellow' : ''}` });
  bar.style.setProperty('--p', (pct / 100).toFixed(4));
  return el('div', { class: 'progress progress-sm meter', role: 'meter', 'aria-valuemin': 0, 'aria-valuemax': max, 'aria-valuenow': v.toFixed(3), title: title || `${pct.toFixed(0)}%` }, bar);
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

// ---------- toasts (Tabler toast, aria-live)
let toastBox;
const TOAST_LOOK = { good: ['circleCheck', 'text-green'], info: ['info', 'text-blue'], bad: ['alert', 'text-red'] };
export function toast(message, { tone = 'good', action = null, timeout = 5000 } = {}) {
  if (!toastBox) {
    toastBox = el('div', { class: 'toasts', 'aria-live': 'polite', 'aria-atomic': 'false' });
    document.body.append(toastBox);
  }
  const [ic, color] = TOAST_LOOK[tone] || TOAST_LOOK.good;
  const body = el('div', { class: 'toast-body' }, icon(ic, `icon ${color}`), el('div', { class: 'grow', text: message }));
  const t = el('div', { class: `toast show ${tone}`, role: tone === 'bad' ? 'alert' : 'status' }, body);
  // Slides out, then leaves the DOM (the timer is a safety net for when animations are off).
  const close = () => {
    if (t.classList.contains('leaving')) return;
    t.classList.add('leaving');
    t.addEventListener('animationend', () => t.remove(), { once: true });
    setTimeout(() => t.remove(), 400);
  };
  if (action) body.append(el('button', { type: 'button', class: 'btn btn-sm', text: action.label, onclick: () => { close(); action.run(); } }));
  body.append(el('button', { type: 'button', class: 'btn-close', 'aria-label': 'Dismiss', onclick: close }));
  toastBox.append(t);
  if (timeout) setTimeout(close, tone === 'bad' ? timeout * 2 : timeout);
  return t;
}

// ---------- dialogs (native <dialog> with Tabler modal parts; focus handled by the browser)
export function confirmDialog({ title, body, confirm = 'Confirm', danger = false }) {
  return new Promise((resolve) => {
    const d = el('dialog', { class: 'app-dialog', 'aria-labelledby': 'dlg-title' });
    const done = (v) => { d.close(); d.remove(); resolve(v); };
    d.append(el('div', { class: 'modal-content' },
      danger ? el('div', { class: 'modal-status bg-danger' }) : null,
      el('div', { class: 'modal-body' },
        el('h2', { class: 'modal-title mb-2', id: 'dlg-title', text: title }), body ? el('p', { class: 'mb-0', text: body }) : null),
      el('div', { class: 'modal-footer' },
        el('button', { type: 'button', class: 'btn me-auto', text: 'Cancel', onclick: () => done(false) }),
        el('button', { type: 'button', class: danger ? 'btn btn-danger' : 'btn btn-primary', 'data-confirm': '1', text: confirm, onclick: () => done(true) }))));
    d.addEventListener('cancel', (e) => { e.preventDefault(); done(false); });
    document.body.append(d);
    d.showModal();
    d.querySelector(danger ? 'button' : 'button[data-confirm]').focus();
  });
}

export function formDialog({ title, intro, fields, submit = 'Save', onSubmit }) {
  const d = el('dialog', { class: 'app-dialog', 'aria-labelledby': 'fdlg-title' });
  const errors = {};
  const shut = () => { d.close(); d.remove(); };
  const form = el('form', { class: 'modal-content', novalidate: true },
    el('div', { class: 'modal-header' }, el('h2', { class: 'modal-title', id: 'fdlg-title', text: title }),
      el('button', { type: 'button', class: 'btn-close', 'aria-label': 'Close', onclick: shut })),
    el('div', { class: 'modal-body' },
      intro ? el('p', { class: 'text-secondary', text: intro }) : null,
      fields.map((f) => {
        const id = `f-${f.name}`;
        const input = f.type === 'checkbox'
          ? el('input', { class: 'form-check-input', type: 'checkbox', name: f.name, id, checked: f.value ? true : null })
          : el('input', { class: 'form-control', id, type: f.type || 'text', name: f.name, value: f.value || '', placeholder: f.placeholder || '', required: f.required ? true : null, 'aria-describedby': `err-${f.name}` });
        errors[f.name] = el('div', { class: 'field-error', id: `err-${f.name}`, 'aria-live': 'polite' });
        return f.type === 'checkbox'
          ? el('label', { class: 'form-check form-switch mb-0', for: id }, input, el('span', { class: 'form-check-label', text: f.label }))
          : el('div', { class: 'mb-3' }, el('label', { class: `form-label${f.required ? ' required' : ''}`, for: id }, f.label), input,
            f.help ? el('small', { class: 'form-hint', text: f.help }) : null, errors[f.name]);
      })),
    el('div', { class: 'modal-footer' },
      el('button', { type: 'button', class: 'btn me-auto', text: 'Cancel', onclick: shut }),
      el('button', { type: 'submit', class: 'btn btn-primary', text: submit })));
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
        shut();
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
    btn.replaceChildren(el('span', { class: 'spinner-border', 'aria-hidden': 'true' }), `${label}...`);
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

// Tabler empty state.
export function emptyState({ iconName = 'check', title, text, action }) {
  return el('div', { class: 'empty' }, el('div', { class: 'empty-icon' }, icon(iconName)), el('p', { class: 'empty-title', text: title }),
    text ? el('p', { class: 'empty-subtitle text-secondary', text }) : null, action ? el('div', { class: 'empty-action' }, action) : null);
}

// Tabler page header: optional pretitle, the h1, a subtitle line and the page's buttons on the right.
export function pageHeader({ pretitle, title, subtitle, actions } = {}) {
  return el('div', { class: 'page-header d-print-none' }, el('div', { class: 'row g-3 align-items-center' },
    el('div', { class: 'col min-w-0' }, pretitle ? el('div', { class: 'page-pretitle', text: pretitle }) : null, el('h1', { class: 'page-title', text: title }),
      subtitle ? el('div', { class: 'page-subtitle', text: subtitle }) : null),
    actions ? el('div', { class: 'col-12 col-sm-auto ms-auto' }, el('div', { class: 'btn-list' }, actions)) : null));
}

// ---------- page shell: Tabler horizontal navbar
// "Working" pill in the top bar while a run (or a single company) is being worked on. Today drives it with its own
// live data (setRunPill); other pages poll the cheap brief endpoint: every 5 s while active, every 30 s otherwise.
let runPillEl = null;
export function setRunPill(live) {
  if (!runPillEl) return;
  const on = !!live?.active;
  runPillEl.hidden = !on;
  if (!on) return;
  const down = live.worker && !live.worker.alive;
  runPillEl.className = `badge run-pill ${down ? 'bg-yellow-lt' : 'bg-blue-lt'}`;
  runPillEl.title = down ? 'Waiting for the worker to start' : 'See what is happening on Today';
  runPillEl.replaceChildren(down ? icon('alert', 'icon') : el('span', { class: 'spinner-border spinner-border-sm', 'aria-hidden': 'true' }),
    el('span', { class: 'pl', text: down ? 'Worker not running' : (live.label ? `${live.label}…` : 'Working…') }));
}
function pollRunPill() {
  let timer = null;
  const tick = async () => {
    let live = null;
    if (!document.hidden) live = await api('GET', '/api/run/live?brief=1').catch(() => null);
    setRunPill(live);
    timer = setTimeout(tick, live?.active ? 5000 : 30_000);
  };
  tick();
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { clearTimeout(timer); tick(); } });
}

export function header(active, { livePill = true } = {}) {
  const nav = [['/', 'Today', 'home', 'home'], ['/review', 'Review', 'review', 'eye'], ['/emails', 'Emails', 'emails', 'mail'], ['/activity', 'Activity', 'activity', 'activity'], ['/settings', 'Settings', 'settings', 'settings']];
  const chips = el('div', { class: 'app-chips', id: 'chips' });
  const bar = el('header', { class: 'navbar navbar-expand d-print-none app-navbar' }, el('div', { class: 'container-xl' },
    el('a', { href: '/', class: 'navbar-brand', 'aria-label': 'Job Outreach home' }, el('span', { class: 'brand-mark' }, icon('send')), el('span', { class: 'brand-word', text: 'Job Outreach' })),
    el('nav', { 'aria-label': 'Main' }, el('ul', { class: 'navbar-nav' }, nav.map(([href, label, key, ic]) => el('li', { class: `nav-item${key === active ? ' active' : ''}` },
      el('a', { class: 'nav-link', href, title: label, 'aria-current': key === active ? 'page' : null }, el('span', { class: 'nav-link-icon' }, icon(ic)), el('span', { class: 'nav-link-title', text: label })))))),
    runPillEl = el('a', { class: 'badge run-pill bg-blue-lt', href: '/#run', hidden: true, role: 'status', 'aria-live': 'polite' }),
    chips,
    el('button', { class: 'btn btn-ghost-secondary btn-sm signout', type: 'button', title: 'Sign out', onclick: async () => { await api('POST', '/api/logout').catch(() => {}); location.href = '/login'; } },
      icon('logout'), el('span', { class: 'signout-text', text: 'Sign out' }))));
  (document.querySelector('.page') || document.body).prepend(bar);
  if (livePill && active !== 'login') pollRunPill();
  return chips;
}

export function modeChips(box, { mode, gmail }) {
  if (!box) return;
  box.replaceChildren(
    mode === 'mock' ? badge('yellow', 'Demo mode', { iconName: 'flask', title: 'No API key: everything is simulated, nothing real is called' }) : statusDot('green', 'Live', { title: 'Real Claude API calls' }),
    gmail?.connected ? badge('secondary', gmail.email || 'Gmail', { iconName: 'mail', title: `Drafts go to ${gmail.email}` })
      : el('a', { class: 'badge bg-yellow-lt', href: '/settings#gmail' }, icon('mail'), el('span', { class: 'pl', text: 'Gmail not connected' })),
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

// Email categories: one per email, the same names and colours on the Emails page, the company page and Today.
export const CATEGORIES = {
  review: { label: 'To review', color: 'purple', icon: 'eye' },
  ready: { label: 'Ready to send', color: 'blue', icon: 'check' },
  queued: { label: 'Queued', color: 'yellow', icon: 'clock' },
  sent: { label: 'Sent', color: 'green', icon: 'send' },
  replied: { label: 'Replied', color: 'teal', icon: 'reply' },
  followup: { label: 'Follow-up due', color: 'azure', icon: 'reply' },
  fix: { label: 'Needs a small fix', color: 'orange', icon: 'alert' },
  skipped: { label: 'Not a fit', color: 'secondary', icon: 'skip' },
  bounced: { label: 'Bounced', color: 'red', icon: 'alert' },
};
export const CATEGORY_ORDER = Object.keys(CATEGORIES);
export function categoryBadge(tab, { text = null, title = null } = {}) {
  const c = CATEGORIES[tab] || CATEGORIES.review;
  return badge(c.color, text || c.label, { iconName: c.icon, title: title || '' });
}
export const STALE_DRAFT_TEXT = 'Old Gmail draft, delete in Gmail';

// The Fix buttons for an email that cannot be sent yet. fix = sendView().fix from the API:
//  - "Fix (free)": code repairs, no model call (length, subject, links, dashes, wording, misplaced achievements ...);
//  - "Rewrite with AI (~₹x)": only when a fact problem is left that code cannot repair, with the reason before paying;
//  - writing issues code cannot repair are listed to edit by hand (free).
export function fixControls(fix, { mock = false, onFree, onPaid } = {}) {
  if (!fix) return [];
  const out = [];
  if (fix.free) {
    out.push(el('button', { type: 'button', class: 'btn btn-primary', title: (fix.freeWhat || []).join('\n'), onclick: (e) => onFree(e.currentTarget) },
      icon('sparkles'), 'Fix (free)'));
  }
  if (fix.paid) {
    const price = mock ? '' : ` (~₹${Number(fix.inr || 0).toFixed(2)})`;
    out.push(el('button', {
      type: 'button', class: 'btn btn-outline-secondary', title: fix.paidReason || '',
      onclick: async (e) => {
        const btn = e.currentTarget;
        const cost = mock ? '' : `, about ₹${Number(fix.inr || 0).toFixed(2)} ($${Number(fix.usd || 0).toFixed(4)})`;
        const ok = await confirmDialog({
          title: `Rewrite with AI${price}?`,
          body: `${fix.free ? 'The free fix runs first. ' : ''}Code cannot fix this fact problem${fix.factCount > 1 ? ` (and ${fix.factCount - 1} more)` : ''}: ${fix.paidReason}. A rewrite makes one writer and one checker call${cost}. Or edit the sentence yourself for free.`,
          confirm: `Rewrite${price}`,
        });
        if (ok) onPaid(btn);
      },
    }, icon('sparkles'), `Rewrite with AI${price}`));
  }
  if (!fix.free && fix.format?.length) out.push(el('span', { class: 'note', text: `Edit to fix (free): ${fix.format[0]}` }));
  if (fix.unchecked) out.push(el('span', { class: 'note', text: 'The fact checker has not read this version: read it, then press "I checked it".' }));
  return out;
}

// The toast after a free fix.
export function freeFixMessage(o) {
  if (!o.changed) return 'Nothing for code to fix';
  const left = o.remaining?.facts?.length ? ' One fact problem is left.' : o.remaining?.rules?.length ? ` Left to edit: ${o.remaining.rules[0]}` : '';
  return `Fixed for free (${o.changes.length + (o.resolved?.length || 0)} change${o.changes.length + (o.resolved?.length || 0) === 1 ? '' : 's'}).${left}`;
}
