// Single-user login. ADMIN_PASSWORD is hashed (scrypt) in memory at boot and the plain value is not kept.
// Session = HMAC-signed cookie, HttpOnly, SameSite=Strict, 7 days.
import { config } from '../config.js';
import { hashPassword, verifyPassword, sign, unsign } from '../lib/crypto.js';

const COOKIE = 'outreach_session';
const MAX_AGE_S = 7 * 24 * 3600;
let pwHash = null;
const attempts = new Map(); // ip -> { n, until }

export function initAuth() {
  pwHash = hashPassword(config.adminPassword);
}

export function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

export function sessionOf(req) {
  const s = unsign(parseCookies(req.headers.cookie)[COOKIE], config.sessionSecret);
  return s && s.exp > Date.now() ? s : null;
}

function setCookie(res, value, maxAge) {
  res.setHeader('Set-Cookie', `${COOKIE}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${config.cookieSecure ? '; Secure' : ''}`);
}

export function login(req, res) {
  const ip = req.ip || 'local';
  const a = attempts.get(ip) || { n: 0, until: 0 };
  if (a.until > Date.now()) return res.status(429).json({ error: 'Too many attempts. Try again in a few minutes.' });
  const ok = typeof req.body?.password === 'string' && verifyPassword(req.body.password, pwHash);
  if (!ok) {
    a.n += 1;
    if (a.n >= 8) { a.until = Date.now() + 15 * 60_000; a.n = 0; }
    attempts.set(ip, a);
    return res.status(401).json({ error: 'Wrong password' });
  }
  attempts.delete(ip);
  setCookie(res, sign({ u: 'kartik', exp: Date.now() + MAX_AGE_S * 1000 }, config.sessionSecret), MAX_AGE_S);
  res.json({ ok: true });
}

export function logout(_req, res) {
  setCookie(res, '', 0);
  res.json({ ok: true });
}

// API: 401 JSON. Pages: redirect to /login. State-changing API calls also need a custom header (CSRF guard).
export function requireAuth(req, res, next) {
  if (!sessionOf(req)) {
    if (req.path.startsWith('/api/')) return res.status(401).json({ error: 'Not signed in' });
    // Back to the same page after signing in (a local path only).
    const next = req.method === 'GET' && /^\/[^/\\]/.test(req.originalUrl) && req.originalUrl !== '/' ? `?next=${encodeURIComponent(req.originalUrl)}` : '';
    return res.redirect(`/login${next}`);
  }
  if (req.method !== 'GET' && req.path.startsWith('/api/') && req.get('x-requested-with') !== 'fetch') {
    return res.status(403).json({ error: 'Missing request header' });
  }
  next();
}
