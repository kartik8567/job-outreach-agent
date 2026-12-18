// Kartik's profile, parsed from his resume. The only allowed source of facts about him.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from '../config.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const dataDir = path.resolve(here, '../../data');

let cached = null;

export function loadProfile({ fresh = false } = {}) {
  if (cached && !fresh) return cached;
  const candidates = [config.profilePath, path.join(dataDir, 'profile.json'), path.join(dataDir, 'profile.example.json')].filter(Boolean);
  const file = candidates.find((f) => fs.existsSync(f));
  if (!file) throw new Error('No profile found. Run: npm run build-profile');
  const profile = JSON.parse(fs.readFileSync(file, 'utf8'));
  profile._file = path.basename(file);
  cached = profile;
  return profile;
}

// Every string in the profile, flattened. Used to verify claims about Kartik.
export function profileStrings(p = loadProfile()) {
  const out = [];
  const walk = (v) => {
    if (typeof v === 'string') out.push(v);
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) if (!k.startsWith('_')) { out.push(k); walk(x); }
  };
  walk(p);
  return out;
}

// Items the writer may pick from: each experience bullet and project, with a stable id.
export function profileItems(p = loadProfile()) {
  const items = [];
  p.experience.forEach((e, i) => e.bullets.forEach((b, j) => items.push({ id: `exp${i}.${j}`, where: `${e.title}, ${e.company} (${e.dates})`, text: b })));
  p.projects.forEach((pr, i) => pr.bullets.forEach((b, j) => items.push({ id: `proj${i}.${j}`, where: `Project: ${pr.name} (${pr.stack.join(', ')})`, text: b })));
  return items;
}

// One link only (GitHub, or a portfolio when the profile has one): fewer links reads as a person, not a campaign.
export function signature(p = loadProfile()) {
  const c = p.contact || {};
  return [config.fromName || p.name, c.portfolio || c.github, c.phone].filter(Boolean).join('\n');
}
