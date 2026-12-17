// Offline fixtures for the free job APIs (Remotive, Remote OK) and the funding RSS feeds.
// Used by build-fixtures.js; also applied to an existing fixtures/web.json by running this file directly.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FUNDING_FEEDS } from '../src/sources/funding.js';
import { REMOTIVE_URL, REMOTEOK_URL } from '../src/sources/remote.js';

const page = (title, body) => ({ body: `<!doctype html><html><head><title>${title}</title></head><body>${body}</body></html>` });
const nav = (d) => `<nav><a href="https://${d}/about">About</a> <a href="https://${d}/careers">Careers</a> <a href="https://${d}/contact">Contact</a> <a href="https://${d}/blog">Blog</a></nav>`;
const rss = (items) => ({ body: `<?xml version="1.0"?><rss version="2.0"><channel><title>feed</title>${items.map((i) =>
  `<item><title><![CDATA[${i.title}]]></title><link>${i.link}</link><pubDate>${i.date}</pubDate><description><![CDATA[${i.desc || ''}]]></description></item>`).join('')}</channel></rss>`, contentType: 'application/rss+xml' });

export function addExtraFixtures(web) {
  // Remotive: one junior Node.js role open worldwide (kept), one US-only role (dropped).
  web[REMOTIVE_URL] = { body: { jobs: [
    { id: 501, url: 'https://remotive.com/remote-jobs/software-dev/junior-backend-engineer-501', title: 'Junior Backend Engineer (Node.js)', company_name: 'Orbitly',
      job_type: 'full_time', publication_date: '2026-12-15T09:00:00', candidate_required_location: 'Worldwide',
      description: '<p>Entry-level role. Node.js, TypeScript, PostgreSQL, REST APIs, Docker. Freshers welcome.</p>' },
    { id: 502, url: 'https://remotive.com/remote-jobs/software-dev/backend-engineer-502', title: 'Backend Engineer', company_name: 'Statesider',
      job_type: 'full_time', publication_date: '2026-12-15T09:00:00', candidate_required_location: 'USA only', description: '<p>Go.</p>' },
  ] } };
  web['https://remotive.com/remote-jobs/software-dev/junior-backend-engineer-501'] = page('Junior Backend Engineer at Orbitly', '<a href="https://orbitly.example">Orbitly website</a>');
  web['https://orbitly.example'] = page('Orbitly | Shipment tracking APIs', `${nav('orbitly.example')}<h1>Orbitly</h1><p>Orbitly builds shipment tracking APIs for small exporters in India and Southeast Asia.</p>`);
  web['https://orbitly.example/about'] = page('About Orbitly', '<p>Orbitly builds shipment tracking APIs for small exporters. We are a team of 12 engineers.</p>');
  web['https://orbitly.example/careers'] = page('Careers at Orbitly', '<p>We hire freshers. Write to careers@orbitly.example.</p>');
  // Remote OK: the terms element, then one US-only post (dropped).
  web[REMOTEOK_URL] = { body: [{ legal: 'API terms' }, { id: '9001', position: 'Senior Platform Engineer', company: 'BigCo', location: 'USA', date: '2026-12-14T10:00:00+00:00', url: 'https://remoteok.com/remote-jobs/9001', description: '' }] };

  // Funding feeds: Inc42 has one fresh seed round (kept), one stale round (dropped) and a VC fund close (not a startup).
  for (const f of FUNDING_FEEDS) web[f.url] = rss([]);
  web[FUNDING_FEEDS[0].url] = rss([
    { title: 'Ferrous Labs Raises Rs 12 Cr In Seed Round Led By Blume Ventures', link: 'https://inc42.com/buzz/ferrous-labs-raises-seed/', date: 'Thu, 10 Dec 2026 06:30:00 +0000', desc: 'Ferrous Labs builds inventory software for steel traders.' },
    { title: 'Oldco Raises $5 Mn Series A', link: 'https://inc42.com/buzz/oldco-series-a/', date: 'Mon, 03 Aug 2026 06:30:00 +0000' },
    { title: 'Epiq Capital Marks Final Close Of Its $225 Mn Fund II', link: 'https://inc42.com/buzz/epiq-fund-ii/', date: 'Wed, 09 Dec 2026 06:30:00 +0000' },
  ]);
  web['https://inc42.com/buzz/ferrous-labs-raises-seed/'] = page('Ferrous Labs Raises Rs 12 Cr', '<p>Founded in 2024, <a href="https://ferrouslabs.example">Ferrous Labs</a> builds inventory software for steel traders.</p>');
  web['https://ferrouslabs.example'] = page('Ferrous Labs | Inventory for steel traders', `${nav('ferrouslabs.example')}<h1>Ferrous Labs</h1><p>Ferrous Labs builds inventory and billing software for steel traders in India.</p>`);
  web['https://ferrouslabs.example/about'] = page('About Ferrous Labs', '<p>Ferrous Labs builds inventory and billing software for steel traders. Our backend is Node.js and PostgreSQL.</p>');
  web['https://ferrouslabs.example/careers'] = page('Careers at Ferrous Labs', '<p>We are growing our engineering team after our seed round. Write to jobs@ferrouslabs.example.</p>');
  return web;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const file = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../fixtures/web.json');
  const web = addExtraFixtures(JSON.parse(fs.readFileSync(file, 'utf8')));
  fs.writeFileSync(file, JSON.stringify(web, null, 1) + '\n');
  console.log('fixtures/web.json updated');
}
