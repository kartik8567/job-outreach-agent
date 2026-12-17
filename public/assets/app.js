// Shared helpers. All data is inserted with textContent / safe attributes, never innerHTML.
const App = (() => {
  async function api(method, url, body) {
    const res = await fetch(url, {
      method,
      headers: { 'x-requested-with': 'fetch', ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (res.status === 401) { location.href = '/login'; throw new Error('Not signed in'); }
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.error || `Request failed (${res.status})`);
    return json;
  }

  // el('div', {class: 'x', text: 'hi'}, child, child)
  function el(tag, attrs = {}, ...children) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === 'text') n.textContent = v;
      else if (k === 'class') n.className = v;
      else if (k === 'href') n.setAttribute('href', safeUrl(v));
      else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else n.setAttribute(k, v === true ? '' : v);
    }
    for (const c of children.flat()) if (c != null && c !== false) n.append(c instanceof Node ? c : document.createTextNode(String(c)));
    return n;
  }

  function safeUrl(u) {
    const s = String(u || '');
    return /^(https?:\/\/|\/)/i.test(s) ? s : '#';
  }

  const extLink = (url, text) => el('a', { href: url, target: '_blank', rel: 'noopener noreferrer', text: text || url });
  const pill = (text, kind = '') => el('span', { class: `pill ${kind}`, text });

  function flash(msg, isErr = false) {
    const f = document.getElementById('flash');
    if (!f) return;
    f.textContent = msg;
    f.className = `flash${isErr ? ' err' : ''}`;
    clearTimeout(flash.t);
    flash.t = setTimeout(() => { f.textContent = ''; }, 7000);
  }

  // Runs an async action with the button disabled and errors shown in the flash line.
  async function busy(btn, fn) {
    if (btn) btn.disabled = true;
    try { return await fn(); } catch (err) { flash(err.message, true); return null; } finally { if (btn) btn.disabled = false; }
  }

  const fmtDate = (d) => (d ? new Date(d).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : '');
  const usd = (x) => `$${Number(x || 0).toFixed(Number(x) < 0.1 ? 4 : 2)}`;
  const inr = (x, rate) => `₹${(Number(x || 0) * (rate || 88)).toFixed(2)}`;

  function renderStatus(mode, gmail) {
    const box = document.getElementById('status');
    if (!box) return;
    box.replaceChildren(
      mode === 'mock' ? pill('MOCK MODE: no real API calls', 'warn') : pill('LIVE', 'ok'),
      gmail?.connected ? pill(`Gmail: ${gmail.email}${gmail.mode === 'mock' ? ' (mock)' : ''}`, 'ok') : pill('Gmail not connected (.eml export)', 'warn'),
    );
  }

  document.addEventListener('DOMContentLoaded', () => {
    document.getElementById('logout')?.addEventListener('click', async () => {
      await fetch('/api/logout', { method: 'POST' });
      location.href = '/login';
    });
  });

  return { api, el, extLink, pill, flash, busy, fmtDate, usd, inr, renderStatus };
})();
