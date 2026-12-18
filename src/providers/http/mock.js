// Offline fetcher for tests and MOCK_MODE: serves pages and API responses from fixtures/web.json.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES = path.resolve(here, '../../../fixtures/web.json');

export function createMockHttp(extra = {}) {
  const table = { ...JSON.parse(fs.readFileSync(FIXTURES, 'utf8')), ...extra };
  const calls = [];
  const norm = (u) => u.replace(/\/$/, '');
  const find = (url) => table[url] ?? table[norm(url)] ?? null;
  return {
    name: 'mock',
    calls,
    table,
    async getPage(url) {
      calls.push(url);
      const u = new URL(url);
      const robots = find(`${u.protocol}//${u.host}/robots.txt`);
      if (robots) {
        const { parseRobots } = await import('./robots.js');
        if (!parseRobots(robots.body).isAllowed(u.pathname)) return { status: 0, url, blocked: 'robots.txt', body: '', contentType: '' };
      }
      const hit = find(url);
      if (!hit) return { status: 404, url, body: '', contentType: 'text/html' };
      return { status: hit.status ?? 200, url: hit.url ?? url, contentType: hit.contentType ?? 'text/html', body: typeof hit.body === 'string' ? hit.body : JSON.stringify(hit.body) };
    },
    async getText(url) {
      calls.push(url);
      const hit = find(url);
      if (!hit) throw new Error(`GET ${url} -> 404 (mock)`);
      return typeof hit.body === 'string' ? hit.body : JSON.stringify(hit.body);
    },
    // POST APIs: a fixture keyed "POST <url> <location>" (or "POST <url>") answers; otherwise 404.
    async postJson(url, body = {}) {
      calls.push(`POST ${url}`);
      const hit = table[`POST ${url} ${body.location || ''}`.trim()] ?? table[`POST ${url}`] ?? null;
      if (!hit) throw new Error('POST -> 404 (mock)');
      return typeof hit.body === 'string' ? JSON.parse(hit.body) : hit.body;
    },
    async getJson(url) {
      calls.push(url);
      const hit = find(url);
      if (!hit) throw new Error(`GET ${url} -> 404 (mock)`);
      return typeof hit.body === 'string' ? JSON.parse(hit.body) : hit.body;
    },
  };
}
