// Real Gmail provider: OAuth installed-app flow (PKCE + loopback redirect) and Gmail REST API.
// Scopes: gmail.compose (drafts, and sending the one email Kartik presses Send on) and gmail.readonly (sent/replies).
// sendDraft / sendMessage are called only from src/pipeline/send.js, which refuses any email he did not ask to send.
import crypto from 'node:crypto';
import { config } from '../../config.js';
import { query } from '../../db/pool.js';
import { encrypt, decrypt } from '../../lib/crypto.js';
import { buildMime, toBase64Url } from '../../lib/mime.js';

const API = 'https://gmail.googleapis.com/gmail/v1/users/me';
const pending = new Map(); // state -> { verifier, at }
let accessCache = null; // { token, exp }

export function redirectUri() {
  return process.env.GOOGLE_REDIRECT_URI || `${config.publicBaseUrl.replace('localhost', '127.0.0.1')}/oauth/google/callback`;
}

export function oauthConfigured() {
  return Boolean(config.google.clientId && config.google.clientSecret && /^[0-9a-f]{64}$/i.test(config.tokenEncKey));
}

export function startAuth() {
  const state = crypto.randomBytes(16).toString('hex');
  const verifier = crypto.randomBytes(32).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  pending.set(state, { verifier, at: Date.now() });
  for (const [k, v] of pending) if (Date.now() - v.at > 15 * 60_000) pending.delete(k);
  const p = new URLSearchParams({
    client_id: config.google.clientId,
    redirect_uri: redirectUri(),
    response_type: 'code',
    scope: config.google.scopes.join(' '),
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: 'false',
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${p}`;
}

async function tokenRequest(form) {
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(form),
    signal: AbortSignal.timeout(15000),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Google token endpoint: ${json.error || res.status} ${json.error_description || ''}`.trim());
  return json;
}

export async function finishAuth({ code, state }) {
  const p = pending.get(state);
  if (!p) throw new Error('OAuth state is missing or expired. Start the Gmail connection again.');
  pending.delete(state);
  const tok = await tokenRequest({
    code, client_id: config.google.clientId, client_secret: config.google.clientSecret,
    redirect_uri: redirectUri(), grant_type: 'authorization_code', code_verifier: p.verifier,
  });
  if (!tok.refresh_token) throw new Error('Google did not return a refresh token. Remove the app at myaccount.google.com/permissions and connect again.');
  const granted = String(tok.scope || '').split(' ');
  for (const s of config.google.scopes) if (!granted.includes(s)) throw new Error(`Scope not granted: ${s}. Tick both Gmail boxes on the consent screen.`);
  accessCache = { token: tok.access_token, exp: Date.now() + (tok.expires_in - 60) * 1000 };
  const profile = await api('GET', '/profile');
  await query(
    `INSERT INTO oauth_tokens(provider, account_email, enc_refresh_token, scopes) VALUES ('google',$1,$2,$3)
     ON CONFLICT (provider) DO UPDATE SET account_email=EXCLUDED.account_email, enc_refresh_token=EXCLUDED.enc_refresh_token,
       scopes=EXCLUDED.scopes, created_at=now()`,
    [profile.emailAddress, encrypt(tok.refresh_token, config.tokenEncKey), tok.scope],
  );
  return profile.emailAddress;
}

async function accessToken() {
  if (accessCache && accessCache.exp > Date.now()) return accessCache.token;
  const { rows } = await query(`SELECT enc_refresh_token FROM oauth_tokens WHERE provider='google'`);
  if (!rows[0]) throw new Error('Gmail is not connected');
  const tok = await tokenRequest({
    client_id: config.google.clientId, client_secret: config.google.clientSecret,
    refresh_token: decrypt(rows[0].enc_refresh_token, config.tokenEncKey), grant_type: 'refresh_token',
  });
  accessCache = { token: tok.access_token, exp: Date.now() + (tok.expires_in - 60) * 1000 };
  return accessCache.token;
}

async function api(method, path, body) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { authorization: `Bearer ${await accessToken()}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(30000),
  });
  if (res.status === 404) return null;
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Gmail API ${method} ${path.split('?')[0]}: ${res.status} ${json.error?.message || ''}`.trim());
  return json;
}

const header = (msg, name) => msg.payload?.headers?.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value || null;

function plainText(part) {
  if (!part) return '';
  if (part.mimeType === 'text/plain' && part.body?.data) return Buffer.from(part.body.data, 'base64url').toString('utf8');
  return (part.parts || []).map(plainText).filter(Boolean).join('\n');
}

function htmlPart(part) {
  if (!part) return '';
  if (part.mimeType === 'text/html' && part.body?.data) return Buffer.from(part.body.data, 'base64url').toString('utf8');
  return (part.parts || []).map(htmlPart).filter(Boolean).join('\n');
}

export function createGoogleGmail() {
  return {
    name: 'google',
    async status() {
      const { rows } = await query(`SELECT account_email, created_at FROM oauth_tokens WHERE provider='google'`);
      const at = rows[0]?.created_at || null;
      return {
        connected: !!rows[0], email: rows[0]?.account_email || null, mode: 'gmail', configured: oauthConfigured(),
        connectedAt: at,
        // While the Google consent screen is in Testing, refresh tokens expire 7 days after sign-in.
        testingExpiresAt: at ? new Date(new Date(at).getTime() + 7 * 86400_000).toISOString() : null,
      };
    },
    async disconnect() {
      accessCache = null;
      await query(`DELETE FROM oauth_tokens WHERE provider='google'`);
    },
    async createDraft({ to, subject, body, attachment, threadId, inReplyTo, references, fromEmail, fromName }) {
      const raw = buildMime({ fromName, fromEmail, to, subject, body, attachment, inReplyTo, references });
      const rfcMessageId = raw.match(/^Message-ID: (.+)$/m)[1].trim();
      const out = await api('POST', '/drafts', { message: { raw: toBase64Url(raw), ...(threadId ? { threadId } : {}) } });
      return { draftId: out.id, messageId: out.message.id, threadId: out.message.threadId, rfcMessageId };
    },
    // Sends an existing draft (no duplicate message). Returns the sent message ids.
    async sendDraft(draftId) {
      const m = await api('POST', '/drafts/send', { id: draftId });
      if (!m) throw new Error('Gmail draft not found');
      return { messageId: m.id, threadId: m.threadId };
    },
    // Sends a message built here (plain text + the resume PDF). threadId keeps a follow-up in the same conversation.
    async sendMessage({ to, subject, body, attachment, threadId, inReplyTo, references, fromEmail, fromName, messageId }) {
      const raw = buildMime({ fromName, fromEmail, to, subject, body, attachment, inReplyTo, references, messageId });
      const m = await api('POST', '/messages/send', { raw: toBase64Url(raw), ...(threadId ? { threadId } : {}) });
      return { messageId: m.id, threadId: m.threadId, rfcMessageId: raw.match(/^Message-ID: (.+)$/m)[1].trim(), raw };
    },
    async draftExists(draftId) {
      return Boolean(await api('GET', `/drafts/${encodeURIComponent(draftId)}?format=minimal`));
    },
    // Read-only: list message ids for a Gmail search (job-alert senders only), then read one message.
    async searchMessages(q, max = 50) {
      const out = await api('GET', `/messages?q=${encodeURIComponent(q)}&maxResults=${max}`);
      return (out?.messages || []).map((m) => m.id);
    },
    async getMessage(id) {
      const m = await api('GET', `/messages/${encodeURIComponent(id)}?format=full`);
      if (!m) return null;
      return { id: m.id, threadId: m.threadId, from: header(m, 'From'), subject: header(m, 'Subject'), date: new Date(Number(m.internalDate)), html: htmlPart(m.payload), text: plainText(m.payload) || m.snippet || '' };
    },
    async getThread(threadId) {
      const t = await api('GET', `/threads/${encodeURIComponent(threadId)}?format=full`);
      if (!t) return null;
      return (t.messages || []).map((m) => ({
        id: m.id,
        labels: m.labelIds || [],
        from: header(m, 'From'),
        to: header(m, 'To'),
        subject: header(m, 'Subject'),
        rfcMessageId: header(m, 'Message-ID') || header(m, 'Message-Id'),
        references: header(m, 'References'),
        date: new Date(Number(m.internalDate)),
        snippet: m.snippet || '',
        text: plainText(m.payload) || m.snippet || '',
      }));
    },
  };
}
