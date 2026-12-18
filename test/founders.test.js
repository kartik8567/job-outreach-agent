// Founder / CEO / CTO contacts: names from their own pages, GitHub and job posts; an address only when the
// person published it (company site, GitHub public email, profile README, personal site). Never guessed,
// LinkedIn never fetched. Contact priority and the greeting follow from it.
import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { foundersInText, plausibleName, leadFounder } from '../src/pipeline/founders.js';
import { discover } from '../src/pipeline/discover.js';
import { researchCompany } from '../src/pipeline/research.js';
import { findContact } from '../src/pipeline/contact.js';
import { writeEmail } from '../src/pipeline/writer.js';
import { createMockHttp } from '../src/providers/http/mock.js';
import { resetDb, useMocks, closeDb, query, companyId } from './helpers.js';

after(closeDb);

const page = (title, body) => ({ body: `<!doctype html><html><head><title>${title}</title></head><body><nav><a href="https://tiffinbox.example/about">About</a> <a href="https://tiffinbox.example/careers">Careers</a></nav>${body}</body></html>` });

test('founder names and roles come out of ordinary about-page wording', () => {
  const got = foundersInText('Meet the team. Riya Sharma, Co-founder & CTO, ran payments at a bank. Our CEO: Arjun Mehta. Talk to Priya Nair, our Talent Lead. Founded in 2023 by Kabir Das and Meera Rao.', { companyName: 'Tiffinbox Labs' });
  const by = Object.fromEntries(got.map((p) => [p.name, p.role]));
  assert.equal(by['Riya Sharma'], 'Co-founder & CTO');
  assert.equal(by['Arjun Mehta'], 'CEO');
  assert.equal(by['Kabir Das'], 'Founder');
  assert.equal(by['Meera Rao'], 'Founder');
  assert.equal(by['Priya Nair'], undefined, 'not a founder');
  assert.equal(leadFounder(got).name, 'Arjun Mehta', 'the CEO is greeted when a company inbox is used');
  for (const bad of ['Our Team', 'Meet Riya', 'Tiffinbox Labs', 'Read More', 'CEO Office']) assert.equal(plausibleName(bad, 'Tiffinbox Labs'), false, bad);
});

let mocks;
let id;
async function setup(extra) {
  await resetDb();
  mocks = useMocks({ http: createMockHttp(extra) });
  await discover();
  id = await companyId('tiffinbox.example');
  await researchCompany(id);
}
const contacts = async () => (await query('SELECT * FROM contacts WHERE company_id=$1 ORDER BY is_primary DESC, score DESC', [id])).rows;

test('priority 1: a founder\'s own published address (company site) wins over careers@; greeting uses the first name', async () => {
  await setup({
    'https://tiffinbox.example/about': page('About Tiffinbox Labs', '<p>Tiffinbox Labs builds the ordering and dispatch platform behind home-style meal subscriptions.</p><p>Riya Sharma, Co-founder &amp; CTO. Write to her at <a href="mailto:riya@tiffinbox.example">riya@tiffinbox.example</a>.</p>'),
  });
  const out = await findContact(id);
  assert.equal(out.contact.email, 'riya@tiffinbox.example');
  assert.equal(out.contact.contact_type, 'founder');
  const [primary] = await contacts();
  assert.equal(primary.email, 'riya@tiffinbox.example');
  assert.equal(primary.contact_type, 'founder');
  assert.equal(primary.source_url, 'https://tiffinbox.example/about', 'proof is the page that published it');
  const { rows: people } = await query('SELECT name, role, source_url FROM company_people WHERE company_id=$1', [id]);
  assert.deepEqual(people.map((p) => [p.name, p.role]), [['Riya Sharma', 'Co-founder & CTO']]);
  const e = await writeEmail(id);
  assert.match(e.body, /^Hi Riya,\n/);
  assert.equal(e.to_email, 'riya@tiffinbox.example');
});

test('a founder\'s public GitHub email counts as self-published; nothing is built from a name; LinkedIn is never fetched', async () => {
  await setup({
    'https://tiffinbox.example/about': page('About Tiffinbox Labs', '<p>Tiffinbox Labs builds the ordering and dispatch platform behind home-style meal subscriptions.</p><p>Founded by Arjun Mehta (CEO) and Kabir Das.</p>'),
    'https://api.github.com/orgs/tiffinbox/public_members?per_page=4': { body: [{ login: 'arjunm' }, { login: 'kabird' }, { login: 'someintern' }] },
    'https://api.github.com/users/arjunm': { body: { login: 'arjunm', name: 'Arjun Mehta', email: 'arjun@arjun.dev', bio: 'Building Tiffinbox', blog: '' } },
    'https://api.github.com/users/kabird': { body: { login: 'kabird', name: 'Kabir Das', email: null, bio: 'Co-founder', blog: 'https://www.linkedin.com/in/kabir-das' } },
    'https://api.github.com/users/someintern': { body: { login: 'someintern', name: 'Some Intern', email: 'intern@example.com', bio: 'Student' } },
  });
  await query(`UPDATE companies SET github_url='https://github.com/tiffinbox' WHERE id=$1`, [id]);
  const out = await findContact(id);
  assert.equal(out.contact.email, 'arjun@arjun.dev');
  assert.equal(out.contact.source_url, 'https://github.com/arjunm');
  assert.equal(out.contact.source_kind, 'founder_github');
  const all = (await contacts()).map((c) => c.email);
  assert.ok(!all.includes('kabir@tiffinbox.example') && !all.includes('arjun@tiffinbox.example'), 'never constructed');
  assert.ok(!all.includes('intern@example.com'), 'only founders, CEOs and CTOs');
  assert.ok(!mocks.http.calls.some((u) => /linkedin\.com/.test(u)), 'LinkedIn is never fetched');
});

test('priority 2: a company inbox when no founder published an address, still greeting the founder by name', async () => {
  await setup({
    'https://tiffinbox.example/about': page('About Tiffinbox Labs', '<p>Tiffinbox Labs builds the ordering and dispatch platform behind home-style meal subscriptions.</p><p>Arjun Mehta, Founder &amp; CEO.</p>'),
  });
  const out = await findContact(id);
  assert.equal(out.contact.email, 'jobs@tiffinbox.example');
  const [primary] = await contacts();
  assert.equal(primary.contact_type, 'company');
  assert.equal(primary.greet_name, 'Arjun Mehta');
  const e = await writeEmail(id);
  assert.match(e.body, /^Hi Arjun,\n/);
});

test('no founder known: the company inbox and "Hi <Company> team,"', async () => {
  await setup({});
  await findContact(id);
  const [primary] = await contacts();
  assert.equal(primary.contact_type, 'company');
  assert.equal(primary.greet_name, null);
  const e = await writeEmail(id);
  assert.match(e.body, /^Hi Tiffinbox Labs team,\n/);
});

test('a name never runs on into the bio line below it', () => {
  const text = 'Founding & Leadership\n Founder & CEO\n Anupam Shrey\n Architected one of India\'s largest rural networks';
  assert.deepEqual(foundersInText(text, { companyName: 'Plutas.ai' }), [{ name: 'Anupam Shrey', role: 'Founder & CEO' }]);
  assert.deepEqual(foundersInText('Founder & CEO Anupam Shrey Architected one of the largest networks'), [{ name: 'Anupam Shrey', role: 'Founder & CEO' }]);
});

test('testimonials and roles at other companies are not their founders; team cards keep each role with its name', () => {
  // A customer quote on Curium's home page: "... top 3 in AI search.” Jake Digel, CEO, REV LNG, LLC"
  assert.deepEqual(foundersInText('put us in the top 3 in AI search.”\n Jake Digel, CEO, REV LNG, LLC \n #3 most-mentioned', { companyName: 'Curium' }), []);
  assert.deepEqual(foundersInText('the answer.”\n Kamal Hotchandani , Chief Executive Officer, Haute Media Group \n 56%', { companyName: 'Curium' }), []);
  assert.deepEqual(foundersInText('Arjun Mehta, CTO at Othercorp, says it works.', { companyName: 'Ledgerly' }), []);
  assert.deepEqual(foundersInText('Arjun Mehta, CEO, Ledgerly', { companyName: 'Ledgerly' }), [{ name: 'Arjun Mehta', role: 'CEO' }]);
  // Unmannd's team section: name, role, name, role, then "Backed By".
  const card = 'execution.\n Yeshwanth Reddy\n CEO\n Hemaditya Prasad\n CTO\n Backed By\n #JoinUs';
  assert.deepEqual(foundersInText(card, { companyName: 'Unmannd' }), [{ name: 'Yeshwanth Reddy', role: 'CEO' }, { name: 'Hemaditya Prasad', role: 'CTO' }]);
  assert.deepEqual(foundersInText('Founding Engineer Experience (CTO) and a Princeton PhD, Co-founder', { companyName: 'Starloom AI' }), []);
});
