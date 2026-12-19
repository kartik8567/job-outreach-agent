// Never email the same company twice (the planned follow-up in the same thread aside), and one clear category per
// email everywhere. Mock providers only: no live model, Gmail or API calls.
import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { discover, upsertCompany } from '../src/pipeline/discover.js';
import { upsertUnverifiedCompany } from '../src/pipeline/domains.js';
import { processCompany } from '../src/pipeline/run.js';
import { requestSend, performSend, sendBlocker, sendView, sendStatus } from '../src/pipeline/send.js';
import { createGmailDraft } from '../src/pipeline/drafts.js';
import { nameKey, companyKeys, findContacted, duplicateReport, contactedReason } from '../src/pipeline/contacted.js';
import { emailList, emailTab } from '../src/server/emails.js';
import { createApp } from '../src/server/app.js';
import { resetDb, useMocks, closeDb, query, companyId } from './helpers.js';

after(closeDb);
let mocks;
beforeEach(async () => {
  await resetDb();
  mocks = useMocks();
});

const initial = async (cid) => (await query(`SELECT * FROM emails WHERE company_id=$1 AND kind='initial'`, [cid])).rows[0];

// Company A written and sent from the dashboard.
async function sentA() {
  await discover();
  const id = await companyId('tiffinbox.example');
  assert.equal(await processCompany(id), 'email_ready');
  const e = await initial(id);
  const out = await requestSend(e.id);
  assert.equal(out.sent, true);
  return { id, email: await initial(id) };
}

// Company B: another row for the same company (a different domain or name), with a written, unsent email.
async function twin({ name, domain, to }) {
  const { rows: [b] } = await query(`INSERT INTO companies(name, domain, website, source, stage) VALUES ($1,$2,$3,'manual','email_ready') RETURNING id`, [name, domain, `https://${domain}`]);
  await query(`INSERT INTO contacts(company_id, email, source_url, source_kind, is_primary, contact_type) VALUES ($1,$2,$3,'published',true,'company')`, [b.id, to, `https://${domain}/careers`]);
  const { rows: [e] } = await query(
    `INSERT INTO emails(company_id, kind, to_email, subject, body, rules, checker, needs_review) SELECT $1, 'initial', $2, subject, body, rules, checker, false FROM emails WHERE kind='initial' ORDER BY id LIMIT 1 RETURNING *`,
    [b.id, to]);
  return { id: b.id, email: e };
}

test('company keys: names, domains and recipient domains of one company match; free mail hosts do not', () => {
  assert.equal(nameKey('Plutas.ai'), 'plutas');
  assert.equal(nameKey('Starloom AI'), 'starloom');
  assert.equal(nameKey('DocsDocs Technologies'), 'docsdocs');
  const a = companyKeys({ name: 'Astrobase', domain: null });
  const b = companyKeys({ name: 'Astrobase Space', domain: 'astrobase.com' });
  assert.ok([...a].some((k) => b.has(k)), 'astrobase = astrobase.com');
  const c = companyKeys({ name: 'Chargze', domain: 'chargze.com', toEmail: 'contact@chargze.co.in' });
  assert.ok(c.has('d:chargze.co.in') && c.has('n:chargze'));
  const g = companyKeys({ name: 'Foo', toEmail: 'founder@gmail.com' });
  assert.ok(!g.has('d:gmail.com') && g.has('a:founder@gmail.com'));
});

test('send guard: the same email twice is refused, and so is a second company with the same domain, name or address', async () => {
  const a = await sentA();
  // The same email again: nothing new is sent.
  const again = await requestSend(a.email.id);
  assert.equal(again.already, true);
  assert.equal(mocks.gmail.sent.length, 1);
  // Another row, same recipient domain.
  const b = await twin({ name: 'Tiffin Box Kitchens', domain: 'tiffinbox-kitchens.example', to: 'hello@tiffinbox.example' });
  await assert.rejects(requestSend(b.email.id), (err) => err.code === 'duplicate' && /Already emailed Tiffinbox/.test(err.message) && /Open that email/.test(err.message));
  // Another row, same name ("Tiffinbox Labs" = "Tiffinbox"), other domain and address.
  const c = await twin({ name: 'Tiffinbox Labs', domain: 'tiffinboxlabs.example', to: 'jobs@tiffinboxlabs.example' });
  await assert.rejects(requestSend(c.email.id), /Already emailed Tiffinbox/);
  assert.equal(mocks.gmail.sent.length, 1, 'nothing else was sent');
  // A Gmail draft (which could be sent from Gmail by mistake) is refused too.
  await assert.rejects(createGmailDraft(c.email.id), /Already emailed/);
  // An unrelated company is not blocked.
  const other = await twin({ name: 'Ledgerly Books', domain: 'ledgerlybooks.example', to: 'jobs@ledgerlybooks.example' });
  assert.notEqual((await sendBlocker({ ...other.email, domain: 'ledgerlybooks.example' }))?.code, 'duplicate');
});

test('the worker re-checks in the same transaction: a queued duplicate is held, never sent', async () => {
  await sentA();
  const b = await twin({ name: 'Tiffinbox', domain: 'tiffinbox-two.example', to: 'jobs@tiffinbox-two.example' });
  // Queued before the guard existed (or by a race): the worker still refuses it.
  await query(`UPDATE emails SET send_state='queued', send_requested_at=now(), send_scheduled_at=now() WHERE id=$1`, [b.email.id]);
  const out = await performSend(b.email.id);
  assert.match(out.held, /Already emailed Tiffinbox/);
  assert.equal((await query('SELECT send_state FROM emails WHERE id=$1', [b.email.id])).rows[0].send_state, 'failed');
  assert.equal(mocks.gmail.sent.length, 1);
});

test('the planned follow-up is the only exception: same company, same address, after the first email', async () => {
  const a = await sentA();
  const { rows: [f] } = await query(
    `INSERT INTO emails(company_id, kind, parent_id, to_email, subject, body, rules, checker, needs_review)
     VALUES ($1, 'followup', $2, $3, $4, 'Hi,\n\nJust following up on my note.\n\nThanks,', '{}'::jsonb, '{}'::jsonb, false) RETURNING *`,
    [a.id, a.email.id, a.email.to_email, `Re: ${a.email.subject}`]);
  assert.notEqual((await sendBlocker({ ...f, domain: 'tiffinbox.example' }))?.code, 'duplicate');
  await query('UPDATE emails SET to_email=$2 WHERE id=$1', [f.id, 'someone-else@tiffinbox.example']);
  const blocked = await sendBlocker({ ...f, to_email: 'someone-else@tiffinbox.example', domain: 'tiffinbox.example' });
  assert.equal(blocked.code, 'duplicate');
  assert.match(blocked.reason, /same address|only to the address/);
});

test('discovery: a new lead for a company already emailed is kept on it as history, never a new company', async () => {
  const a = await sentA();
  const before = (await query('SELECT count(*)::int AS n FROM companies')).rows[0].n;
  const c = await upsertCompany({ name: 'Tiffinbox', domain: 'tiffinbox.in', source: 'funding:test', track: 'funded', funding: { url: 'https://news.example/t' } });
  assert.equal(c.id, a.id);
  assert.equal(c.created, false);
  const u = await upsertUnverifiedCompany({ name: 'Tiffinbox', source: 'alert:linkedin' });
  assert.equal(u.id, a.id);
  assert.equal((await query('SELECT count(*)::int AS n FROM companies')).rows[0].n, before, 'no new company');
  const { rows: ev } = await query(`SELECT detail FROM events WHERE company_id=$1 AND kind='lead_after_contact'`, [a.id]);
  assert.ok(ev.length >= 2);
  assert.match(ev[0].detail.note, /already emailed/);
  // And a company row that already matched before the guard (a twin) is skipped by the pipeline, never written to.
  const { rows: [t] } = await query(`INSERT INTO companies(name, domain, website, source, stage) VALUES ('Tiffinbox', 'tiffinbox-old.example', 'https://tiffinbox-old.example', 'manual', 'found') RETURNING id`);
  assert.equal(await processCompany(t.id), 'skipped');
  const { rows: [st] } = await query(`SELECT detail FROM events WHERE company_id=$1 AND kind='stage' ORDER BY id DESC LIMIT 1`, [t.id]);
  assert.match(st.detail.reason, /Already emailed Tiffinbox/);
  assert.equal(await initial(t.id), undefined, 'no email written');
});

test('backfill report: twins of emailed companies are listed (and skipped with --apply); sent emails are compared', async () => {
  await sentA();
  const b = await twin({ name: 'Tiffinbox Labs', domain: 'tiffinboxlabs.example', to: 'jobs@tiffinboxlabs.example' });
  const dry = await duplicateReport();
  assert.deepEqual(dry.conflicts, []);
  assert.deepEqual(dry.twins.map((t) => t.company_id), [b.id]);
  assert.equal((await query('SELECT stage FROM companies WHERE id=$1', [b.id])).rows[0].stage, 'email_ready', 'dry run changes nothing');
  await duplicateReport({ apply: true });
  assert.equal((await query('SELECT stage FROM companies WHERE id=$1', [b.id])).rows[0].stage, 'skipped');
});

test('one category per email: sent, follow-up due after 6 days, replied, bounced, already emailed; Today matches the Emails tabs', async () => {
  const a = await sentA();
  const st = await sendStatus();
  let t = await emailTab({ ...a.email, stage: 'sent' }, st);
  assert.equal(t.tab, 'sent');
  t = await emailTab({ ...a.email, stage: 'sent', sent_at: new Date(Date.now() - 7 * 86400_000) }, st);
  assert.equal(t.tab, 'followup');
  t = await emailTab({ ...a.email, stage: 'replied', status: 'replied', replied_at: new Date() }, st);
  assert.equal(t.tab, 'replied');
  t = await emailTab({ ...a.email, send_state: 'bounced', bounced_at: new Date() }, st);
  assert.equal(t.tab, 'bounced');
  const b = await twin({ name: 'Tiffinbox Labs', domain: 'tiffinboxlabs.example', to: 'jobs@tiffinboxlabs.example' });
  const { rows, counts } = await emailList();
  const rb = rows.find((r) => r.id === b.email.id);
  assert.equal(rb.tab, 'skipped');
  assert.equal(rb.code, 'duplicate');
  assert.equal(rows.find((r) => r.id === a.email.id).tab, 'sent');
  assert.equal(Object.values(counts).reduce((x, y) => x + y, 0), rows.length, 'every email in exactly one category');
  // The company page says it was emailed and offers no Send; Today shows the same counts as the Emails page.
  const server = createApp().listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const login = await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: 'test-password' }) });
    const h = { cookie: login.headers.get('set-cookie').split(';')[0], 'x-requested-with': 'fetch' };
    const ca = await (await fetch(`${base}/api/companies/${a.id}`, { headers: h })).json();
    assert.equal(ca.contacted.email_id, a.email.id);
    assert.equal(ca.categories[a.email.id].label, 'Sent');
    const cb = await (await fetch(`${base}/api/companies/${b.id}`, { headers: h })).json();
    assert.equal(cb.contacted.company_id, a.id);
    assert.equal(cb.send[b.email.id].code, 'duplicate');
    assert.equal(cb.send[b.email.id].can, false);
    const home = await (await fetch(`${base}/api/home`, { headers: h })).json();
    const tabs = await (await fetch(`${base}/api/emails`, { headers: h })).json();
    assert.deepEqual(home.review.counts, tabs.counts);
    assert.ok(!home.needs.some((n) => [a.id, b.id].includes(n.companyId) && ['check', 'review'].includes(n.kind)), 'neither is a to-do');
    const sendB = await fetch(`${base}/api/emails/${b.email.id}/send`, { method: 'POST', headers: h });
    assert.equal(sendB.status, 409);
    assert.match((await sendB.json()).error, /Already emailed Tiffinbox/);
  } finally { server.close(); }
  assert.match(contactedReason(await findContacted({ companyId: b.id })), /Already emailed Tiffinbox( Labs)? on \d+ \w+ \(to jobs@tiffinbox\.example\)/);
});

test('send guard: an email to a skipped company is refused', async () => {
  await sentA();
  const s = await twin({ name: 'Ledgerly Books', domain: 'ledgerlybooks.example', to: 'jobs@ledgerlybooks.example' });
  await query(`UPDATE companies SET stage='skipped' WHERE id=$1`, [s.email.company_id]);
  assert.equal((await sendBlocker({ ...s.email }))?.code, 'skipped');
  await assert.rejects(requestSend(s.email.id), /skipped/);
});
