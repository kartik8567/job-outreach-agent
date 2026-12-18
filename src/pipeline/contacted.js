// Never email the same company twice. The only exception is the planned follow-up: kind 'followup', whose parent is
// the sent first email of the same company, to the same address, in the same thread.
//
// "The same company" is matched on any of: the company row, its normalised name ("Plutas.ai" = "Plutas"), its website
// domain, the recipient address, or the recipient's domain (unless it is a free mail host like gmail.com). A domain's
// main label counts as a name too, so "Astrobase" matches astrobase.com and "Starloom AI" matches starloomai.com.
import { query } from '../db/pool.js';
import { normalizeDomain, emailDomain } from '../lib/domain.js';
import { logEvent, setStage } from '../lib/store.js';

export const FREE_MAIL = new Set(['gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'live.com', 'msn.com', 'yahoo.com', 'yahoo.co.in',
  'yahoo.in', 'icloud.com', 'me.com', 'proton.me', 'protonmail.com', 'rediffmail.com', 'aol.com', 'zoho.com', 'zohomail.in', 'gmx.com', 'mail.com']);
// Words that do not tell two companies apart ("Starloom AI" = "Starloom", "DocsDocs Technologies" = "DocsDocs").
const NAME_TAIL = new Set(['ai', 'labs', 'lab', 'technologies', 'technology', 'tech', 'inc', 'llc', 'ltd', 'limited', 'pvt', 'private', 'software',
  'solutions', 'systems', 'hq', 'app', 'apps', 'io', 'co', 'com', 'in', 'corp', 'company', 'india', 'global', 'group', 'the', 'and', 'online']);
const MIN_KEY = 4;

const words = (name) => String(name || '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean);

// "Plutas.ai" -> "plutas", "Starloom AI" -> "starloom", "DocsDocs Technologies" -> "docsdocs".
export function nameKey(name) {
  const w = words(name);
  while (w.length > 1 && NAME_TAIL.has(w.at(-1))) w.pop();
  while (w.length > 1 && w[0] === 'the') w.shift();
  return w.join('');
}

// The main label of a domain: plane.so -> "plane", chargze.co.in -> "chargze".
export function domainRoot(domain) {
  const d = normalizeDomain(domain);
  return d ? d.split('.')[0] : null;
}

export function companyKeys({ name = null, domain = null, toEmail = null } = {}) {
  const keys = new Set();
  const add = (k, v) => { if (v && String(v).length >= MIN_KEY) keys.add(`${k}:${v}`); };
  add('n', nameKey(name));
  add('n', words(name).join(''));
  const d = normalizeDomain(domain);
  if (d) { keys.add(`d:${d}`); add('n', domainRoot(d)); }
  const addr = String(toEmail || '').trim().toLowerCase();
  if (addr.includes('@')) {
    keys.add(`a:${addr}`);
    const rd = emailDomain(addr);
    if (rd && !FREE_MAIL.has(rd)) { keys.add(`d:${rd}`); add('n', domainRoot(rd)); }
  }
  return keys;
}

const CONTACTED = `(e.status IN ('sent', 'replied') OR e.send_state IN ('sent', 'bounced', 'sending') OR e.sent_at IS NOT NULL)`;
const PENDING = `e.send_state = 'queued'`;

/**
 * The earliest email already sent (or being sent; with pending: also queued) to the same company, other than
 * `emailId`. Returns { email_id, company_id, company, to_email, sent_at, state, why } or null. `db` lets the send
 * transaction read under its lock.
 */
export async function findContacted({ emailId = null, companyId = null, name = null, domain = null, toEmail = null, pending = false, db = { query } }) {
  if (companyId && (name == null || domain == null)) {
    const { rows: [c] } = await db.query('SELECT name, domain FROM companies WHERE id=$1', [companyId]);
    name = name ?? c?.name; domain = domain ?? c?.domain;
  }
  const mine = companyKeys({ name, domain, toEmail });
  const { rows } = await db.query(
    `SELECT e.id, e.kind, e.company_id, e.to_email, e.sent_at, e.send_state, e.status, e.send_scheduled_at, c.name, c.domain
     FROM emails e JOIN companies c ON c.id = e.company_id
     WHERE (${CONTACTED}${pending ? ` OR ${PENDING}` : ''}) AND ($1::bigint IS NULL OR e.id <> $1)
     ORDER BY COALESCE(e.sent_at, e.send_scheduled_at, e.updated_at), e.id`, [emailId]);
  for (const r of rows) {
    const theirs = companyKeys({ name: r.name, domain: r.domain, toEmail: r.to_email });
    const same = companyId && Number(r.company_id) === Number(companyId);
    const hit = same ? 'the same company' : [...mine].find((k) => theirs.has(k));
    if (!hit) continue;
    return {
      email_id: Number(r.id), company_id: Number(r.company_id), company: r.name, to_email: r.to_email, kind: r.kind,
      sent_at: r.sent_at || null, state: r.sent_at || ['sent', 'replied'].includes(r.status) ? 'sent' : r.send_state, scheduled_at: r.send_scheduled_at,
      why: same ? 'same company' : hit.startsWith('a:') ? 'same address' : hit.startsWith('d:') ? `same domain (${hit.slice(2)})` : `same name (${hit.slice(2)})`,
    };
  }
  return null;
}

const day = (d) => (d ? new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' }) : null);

// "Already emailed Plane on 18 Dec (to careers@plane.so). Open that email."
export function contactedReason(dup) {
  if (!dup) return null;
  if (dup.state === 'queued') return `Already queued to ${dup.company} (to ${dup.to_email}). Open that email.`;
  if (dup.state === 'sending') return `An email to ${dup.company} is being sent right now (to ${dup.to_email}). Open that email.`;
  return `Already emailed ${dup.company}${dup.sent_at ? ` on ${day(dup.sent_at)}` : ''} (to ${dup.to_email}). Open that email.`;
}

// A company (not yet emailed) that matches one already emailed: skipped with the reason, never written to.
export async function skipIfContacted(companyId) {
  const { rows: [c] } = await query('SELECT id, name, domain, stage FROM companies WHERE id=$1', [companyId]);
  if (!c || ['skipped', 'suppressed', 'sent', 'replied', 'interview', 'rejected'].includes(c.stage)) return null;
  const { rows: [own] } = await query(`SELECT id FROM emails WHERE company_id=$1 AND kind='initial'`, [companyId]);
  const dup = await findContacted({ emailId: own?.id || null, companyId: null, name: c.name, domain: c.domain, pending: true });
  if (!dup || dup.company_id === Number(companyId)) return null;
  await setStage(companyId, 'skipped', { by: 'duplicate check', reason: contactedReason(dup), duplicate_of: dup.company_id, email_id: dup.email_id });
  return dup;
}

// Discovery found a lead for a company already emailed: kept on that company as history, never a new company.
export async function contactedCompanyFor({ name, domain }) {
  const dup = await findContacted({ name, domain });
  if (!dup) return null;
  const { rows: [c] } = await query('SELECT id, stage FROM companies WHERE id=$1', [dup.company_id]);
  return c ? { ...c, dup } : null;
}

export async function noteLeadAfterContact(companyId, dup, { source, title = null, url = null, name = null }) {
  const when = dup?.sent_at ? day(dup.sent_at) : null;
  await logEvent(companyId, 'lead_after_contact', {
    source, title, url, name, email_id: dup?.email_id || null,
    note: `${title ? `New job post: ${title}` : `Found again${name ? ` as "${name}"` : ''}`} (already emailed${when ? ` on ${when}` : ''})`,
  });
}

/**
 * Over the current data: companies not yet emailed that match one already emailed, and sent emails that match
 * each other (two companies emailed that are really one). Read-only; `apply` skips the first kind.
 */
export async function duplicateReport({ apply = false } = {}) {
  const { rows: sent } = await query(
    `SELECT e.id, e.company_id, e.to_email, e.sent_at, c.name, c.domain FROM emails e JOIN companies c ON c.id=e.company_id
     WHERE ${CONTACTED} AND e.kind='initial' ORDER BY e.sent_at NULLS LAST, e.id`);
  const conflicts = [];
  for (let i = 0; i < sent.length; i++) {
    for (let j = 0; j < i; j++) {
      const a = companyKeys({ name: sent[i].name, domain: sent[i].domain, toEmail: sent[i].to_email });
      const b = companyKeys({ name: sent[j].name, domain: sent[j].domain, toEmail: sent[j].to_email });
      const k = [...a].find((x) => b.has(x));
      if (k) conflicts.push({ first: { email_id: sent[j].id, company: sent[j].name, to: sent[j].to_email }, second: { email_id: sent[i].id, company: sent[i].name, to: sent[i].to_email }, key: k });
    }
  }
  const { rows: open } = await query(
    `SELECT c.id, c.name, c.domain, c.stage, (SELECT to_email FROM emails e WHERE e.company_id=c.id AND e.kind='initial') AS to_email
     FROM companies c WHERE c.stage NOT IN ('skipped', 'suppressed', 'sent', 'replied', 'interview', 'rejected')
       AND NOT EXISTS (SELECT 1 FROM emails e WHERE e.company_id=c.id AND ${CONTACTED})`);
  const twins = [];
  for (const c of open) {
    const dup = await findContacted({ name: c.name, domain: c.domain, toEmail: c.to_email });
    if (!dup) continue;
    twins.push({ company_id: c.id, company: c.name, stage: c.stage, matches: dup.company, email_id: dup.email_id, why: dup.why });
    if (apply) await setStage(c.id, 'skipped', { by: 'duplicate check', reason: contactedReason(dup), duplicate_of: dup.company_id, email_id: dup.email_id });
  }
  return { sent: sent.length, conflicts, twins };
}
