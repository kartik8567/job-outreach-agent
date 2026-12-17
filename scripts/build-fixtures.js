// Builds the offline fixtures used by tests and the MOCK_MODE demo.
// All companies here are FICTIONAL (.example domains) so the demo never states made-up facts about real firms.
// Usage: node scripts/build-fixtures.js
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { addExtraFixtures } from './fixtures-extra.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.resolve(here, '../fixtures');

const page = (title, body) => ({ body: `<!doctype html><html><head><title>${title}</title></head><body>${body}</body></html>` });
const nav = (d) => `<nav><a href="https://${d}/about">About</a> <a href="https://${d}/careers">Careers</a> <a href="https://${d}/contact">Contact</a> <a href="https://${d}/blog">Blog</a></nav>`;

const companies = [
  {
    name: 'Ledgerly', domain: 'ledgerly.example', ats: 'greenhouse', token: 'ledgerly',
    about: 'Ledgerly builds invoice reconciliation software that matches bank entries to invoices automatically. It is used by finance teams at Indian small and mid-sized businesses.',
    careers: '<p>We hire engineers who like boring, reliable systems. Write to <a href="mailto:careers@ledgerly.example">careers@ledgerly.example</a> with your resume.</p>',
    contact: '<p>Support: support@ledgerly.example. Press: press@ledgerly.example.</p>',
    jobs: [
      { title: 'Backend Engineer (SDE 1)', location: 'Bengaluru, India', desc: 'Work on our Node.js and PostgreSQL services that import bank statements and match them to invoices. We use Redis queues and Docker. 0-2 years of experience; freshers with strong projects are welcome.' },
      { title: 'Senior Backend Engineer', location: 'Bengaluru, India', desc: '5+ years building payment systems.' },
      { title: 'Sales Manager', location: 'Mumbai, India', desc: 'Own enterprise accounts.' },
    ],
    news: [
      { text: 'launched AutoMatch, which reconciles UPI payments against open invoices in real time', date: '2026-11-18', url: 'https://ledgerly.example/blog/automatch-launch' },
      { text: 'opened a Bengaluru engineering office and said it is hiring backend engineers', date: '2026-10-02', url: 'https://news.example/ledgerly-bengaluru-office' },
    ],
    linkedin: 'https://www.linkedin.com/company/ledgerly-example',
  },
  {
    name: 'Tiffinbox Labs', domain: 'tiffinbox.example', ats: 'lever', token: 'tiffinbox',
    about: 'Tiffinbox Labs builds the ordering and dispatch platform behind home-style meal subscriptions. Office workers in Gurugram and Noida use it to order daily tiffins.',
    careers: '<p>Open roles are listed below. Questions about hiring: <a href="mailto:jobs@tiffinbox.example">jobs@tiffinbox.example</a>.</p>',
    contact: '<p>Customer care: care@tiffinbox.example</p>',
    jobs: [
      { title: 'Full Stack Developer - Freshers', location: 'Gurugram', desc: 'Build features in our React and Node.js apps, WhatsApp order updates, and webhooks from payment providers. Freshers and 0-1 years welcome.' },
    ],
    news: [
      { text: 'started sending order updates on WhatsApp to all subscribers', date: '2026-12-01', url: 'https://tiffinbox.example/blog/whatsapp-order-updates' },
    ],
    linkedin: 'https://www.linkedin.com/company/tiffinbox-example',
  },
  {
    name: 'Kirana Cloud', domain: 'kiranacloud.example', ats: 'ashby', token: 'kiranacloud',
    about: 'Kirana Cloud builds billing and stock software for neighbourhood grocery stores. Store owners use it on a phone to bill customers and reorder stock.',
    careers: '<p>Apply through the job links on this page. We read every application.</p>',
    contact: '<p>For product help, use the in-app chat.</p>',
    jobs: [
      { title: 'Software Engineer, Backend (0-2 years)', location: 'Noida, India', desc: 'Python and PostgreSQL services for billing and inventory. 0-2 years.' },
    ],
    news: [
      { text: 'released offline billing so stores can keep billing when the internet drops', date: '2026-11-05', url: 'https://kiranacloud.example/blog/offline-billing' },
    ],
    linkedin: null,
  },
  {
    name: 'Shiplane', domain: 'shiplane.example', ats: null,
    about: 'Shiplane builds shipment tracking APIs for e-commerce brands. Brands use it to send customers live delivery updates from many courier partners.',
    careers: '<p>We are a remote team across India. Talk to Priya Nair, our Talent Lead, at <a href="mailto:priya@shiplane.example">priya@shiplane.example</a>, or write to hiring@shiplane.example.</p>',
    contact: '<p>Sales: sales@shiplane.example</p>',
    jobs: [],
    hn: { title: 'Node.js Developer', location: 'REMOTE (India)', desc: 'Shiplane | Node.js Developer | REMOTE (India) | Full-time | https://shiplane.example<p>We build shipment tracking APIs. Looking for a Node.js developer with 0-2 years of experience who has worked with webhooks and queues.' },
    news: [
      { text: 'added webhook retries with backoff to its tracking API', date: '2026-11-25', url: 'https://shiplane.example/blog/webhook-retries' },
      { kind: 'person', name: 'Priya Nair', role: 'Talent Lead', text: 'Priya Nair is the Talent Lead at Shiplane', url: 'https://shiplane.example/careers' },
    ],
    linkedin: 'https://www.linkedin.com/company/shiplane-example',
  },
  {
    name: 'Medwise', domain: 'medwise.example', ats: null,
    about: 'Medwise builds appointment and records software for small clinics. Doctors in Delhi use it to book patients and keep prescriptions in one place.',
    careers: '<p>Interested in joining? Email <a href="mailto:talent@medwise.example">talent@medwise.example</a>.</p>',
    contact: '<p>Privacy questions: privacy@medwise.example</p>',
    jobs: [],
    web: { title: 'Python Developer (Fresher)', location: 'Delhi', url: 'https://medwise.example/careers/python-developer', why: 'Fresher Python role on the company careers page, posted this month.' },
    news: [
      { text: 'launched WhatsApp appointment reminders for clinics', date: '2026-12-08', url: 'https://medwise.example/blog/whatsapp-reminders' },
    ],
    linkedin: null,
  },
  {
    name: 'Byteforge', domain: 'byteforge.example', ats: 'greenhouse', token: 'byteforge',
    about: 'Byteforge builds internal tools for logistics companies. Operations teams use it to plan routes and track drivers.',
    careers: '<p>See open roles below.</p>', contact: '<p>hello@byteforge.example</p>',
    jobs: [{ title: 'Software Developer', location: 'Bengaluru', desc: 'Build REST APIs in Node.js. Entry level.' }],
    news: [{ text: 'shipped a route planner for same-day deliveries', date: '2026-11-12', url: 'https://byteforge.example/blog/route-planner' }],
    linkedin: null,
  },
  {
    name: 'Quillstack', domain: 'quillstack.example', ats: 'greenhouse', token: 'quillstack',
    about: 'Quillstack builds a writing assistant for legal teams.', careers: '<p>Open roles below.</p>', contact: '<p>team@quillstack.example</p>',
    jobs: [{ title: 'Backend Developer', location: 'Remote, India', desc: 'Python, FastAPI. Junior role.' }],
    news: [], linkedin: null,
  },
];

const web = {};
const seed = { _note: 'Fictional demo companies for MOCK_MODE.', companies: [] };
const llm = { discover_jobs: [], research_extra: {}, linkedin: {} };

for (const c of companies) {
  const d = c.domain;
  web[`https://${d}`] = page(`${c.name}`, `${nav(d)}<h1>${c.name}</h1><p>${c.about}</p>`);
  web[`https://${d}/about`] = page(`About ${c.name}`, `${nav(d)}<h1>About us</h1><p>${c.about}</p>`);
  web[`https://${d}/careers`] = page(`Careers at ${c.name}`, `${nav(d)}<h1>Careers</h1>${c.careers}`);
  web[`https://${d}/contact`] = page(`Contact ${c.name}`, `${nav(d)}<h1>Contact</h1>${c.contact}`);
  web[`https://${d}/blog`] = page(`${c.name} blog`, `${nav(d)}<h1>Blog</h1>${c.news.filter((n) => n.url.includes(d) && n.kind !== 'person').map((n) => `<p><a href="${n.url}">${n.text}</a></p>`).join('')}`);
  web[`https://${d}/robots.txt`] = { body: 'User-agent: *\nDisallow: /internal\n', contentType: 'text/plain' };
  for (const n of c.news.filter((x) => x.url.includes(d) && x.kind !== 'person')) web[n.url] = page(n.text, `<h1>${n.text}</h1><p>${n.date}</p>`);
  llm.research_extra[d] = c.news;
  if (c.linkedin) llm.linkedin[d] = c.linkedin;

  if (c.ats) {
    seed.companies.push({ name: c.name, domain: d, ats: c.ats, token: c.token });
    const jobs = c.jobs.map((j, i) => ({ ...j, id: `${c.token}-${i + 1}` }));
    if (c.ats === 'greenhouse') {
      web[`https://boards-api.greenhouse.io/v1/boards/${c.token}/jobs?content=true`] = { body: { jobs: jobs.map((j) => ({
        title: j.title, location: { name: j.location }, absolute_url: `https://job-boards.greenhouse.io/${c.token}/jobs/${j.id}`,
        content: `&lt;p&gt;${j.desc}&lt;/p&gt;`, first_published: '2026-12-10T10:00:00Z', updated_at: '2026-12-12T10:00:00Z' })) } };
    } else if (c.ats === 'lever') {
      web[`https://api.lever.co/v0/postings/${c.token}?mode=json`] = { body: jobs.map((j) => ({
        text: j.title, categories: { location: j.location, allLocations: [j.location] }, hostedUrl: `https://jobs.lever.co/${c.token}/${j.id}`,
        descriptionPlain: j.desc, lists: [], createdAt: Date.parse('2026-12-09T10:00:00Z'), workplaceType: 'onsite', country: 'IN' })) };
    } else {
      web[`https://api.ashbyhq.com/posting-api/job-board/${c.token}`] = { body: { jobs: jobs.map((j) => ({
        title: j.title, location: j.location, secondaryLocations: [], jobUrl: `https://jobs.ashbyhq.com/${c.token}/${j.id}`,
        descriptionPlain: j.desc, publishedAt: '2026-12-11T10:00:00Z', isListed: true, isRemote: false })) } };
    }
  }
  if (c.web) llm.discover_jobs.push({ company: c.name, website: `https://${d}`, title: c.web.title, location: c.web.location, url: c.web.url, why: c.web.why });
  if (c.web) web[c.web.url] = page(c.web.title, `<h1>${c.web.title}</h1><p>Freshers welcome. Python, Flask, PostgreSQL.</p>`);
}

// HN "Who is hiring" (Algolia) with one matching remote-India comment and one that does not match.
const shiplane = companies.find((c) => c.hn);
web['https://hn.algolia.com/api/v1/search_by_date?tags=story,author_whoishiring&hitsPerPage=6'] = { body: { hits: [
  { objectID: '900002', title: 'Ask HN: Who wants to be hired? (December 2026)' },
  { objectID: '900001', title: 'Ask HN: Who is hiring? (December 2026)' },
] } };
web['https://hn.algolia.com/api/v1/search?tags=comment,story_900001&hitsPerPage=1000'] = { body: { hits: [
  { objectID: '900101', parent_id: 900001, created_at: '2026-12-01T17:00:00Z',
    comment_text: shiplane.hn.desc.replace('https://shiplane.example', '<a href="https:&#x2F;&#x2F;shiplane.example" rel="nofollow">https:&#x2F;&#x2F;shiplane.example</a>') },
  { objectID: '900102', parent_id: 900001, created_at: '2026-12-01T17:05:00Z',
    comment_text: 'Acme Robotics | Staff Engineer | ONSITE Berlin | <a href="https:&#x2F;&#x2F;acme.example">acme.example</a><p>10+ years.' },
] } };

addExtraFixtures(web);
fs.writeFileSync(path.join(out, 'web.json'), JSON.stringify(web, null, 1) + '\n');
fs.writeFileSync(path.join(out, 'seed-companies.mock.json'), JSON.stringify(seed, null, 2) + '\n');
fs.writeFileSync(path.join(out, 'mock-llm.json'), JSON.stringify(llm, null, 2) + '\n');
console.log(`fixtures: ${Object.keys(web).length} urls, ${seed.companies.length} ATS boards, ${llm.discover_jobs.length} web-search jobs`);
