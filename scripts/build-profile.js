// Parses the resume HTML into a profile JSON. Facts about Kartik come ONLY from this file.
// Usage: node scripts/build-profile.js [path/to/resume.html]
// Writes data/profile.json (gitignored, used at runtime) and data/profile.example.json (committed).
// The postal address line is never copied into either file.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { htmlToText } from '../src/lib/html.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const src = process.argv[2] || 'C:/Users/Kartik/OneDrive/Desktop/Kartik Resume/resume.html';

// Split on commas that are not inside parentheses: 'AWS (EC2, S3), Docker' -> ['AWS (EC2, S3)', 'Docker']
function splitTopLevel(text) {
  const out = [];
  let depth = 0;
  let cur = '';
  for (const ch of text) {
    if (ch === '(') depth++;
    if (ch === ')') depth = Math.max(0, depth - 1);
    if (ch === ',' && depth === 0) { out.push(cur.trim()); cur = ''; } else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out.filter(Boolean);
}

export function parseResume(html) {
  const body = html.replace(/[\s\S]*<body[^>]*>/i, '').replace(/<\/body>[\s\S]*/i, '');
  const name = htmlToText(body.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1] || '');
  // Contact: only the first line (before <br>). The second line is the postal address and is dropped.
  const contactHtml = body.match(/<div class="contact">([\s\S]*?)<\/div>/i)?.[1] || '';
  const firstLine = htmlToText(contactHtml.split(/<br\s*\/?>/i)[0]);
  const parts = firstLine.split('|').map((s) => s.trim()).filter(Boolean);
  const contact = {
    phone: parts.find((p) => /^\+?\d[\d\s-]{7,}$/.test(p)) || null,
    email: parts.find((p) => /@/.test(p)) || null,
    linkedin: parts.find((p) => /linkedin\.com/i.test(p)) || null,
    github: parts.find((p) => /github\.com/i.test(p)) || null,
  };

  // Split into sections by <h2>.
  const sections = {};
  const re = /<h2[^>]*>([\s\S]*?)<\/h2>([\s\S]*?)(?=<h2|$)/gi;
  let m;
  while ((m = re.exec(body))) sections[htmlToText(m[1]).toLowerCase()] = m[2];

  const lis = (h) => [...String(h || '').matchAll(/<li[^>]*>([\s\S]*?)<\/li>/gi)].map((x) => htmlToText(x[1]));

  const summary = htmlToText(sections.summary || '');

  const skills = {};
  for (const li of [...String(sections.skills || '').matchAll(/<li[^>]*>\s*<b>([\s\S]*?)<\/b>([\s\S]*?)<\/li>/gi)]) {
    const label = htmlToText(li[1]).replace(/:$/, '');
    skills[label] = splitTopLevel(htmlToText(li[2]));
  }

  const experience = [];
  const expRe = /<div class="row"><b>([\s\S]*?)<\/b><b>([\s\S]*?)<\/b><\/div>\s*<div class="sub">([\s\S]*?)<\/div>\s*<ul>([\s\S]*?)<\/ul>/gi;
  while ((m = expRe.exec(sections.experience || ''))) {
    const sub = htmlToText(m[3]);
    const [title, ...rest] = sub.split(',').map((s) => s.trim());
    experience.push({
      company: htmlToText(m[1]),
      dates: htmlToText(m[2]).replace(/\s+-\s+/, ' to '),
      title,
      location: rest.join(', ') || null,
      bullets: lis(m[4]),
    });
  }

  const projects = [];
  const projRe = /<b>([\s\S]*?)<\/b>\s*(?:&nbsp;)?\s*<span class="stack">([\s\S]*?)<\/span>[\s\S]*?<ul>([\s\S]*?)<\/ul>/gi;
  while ((m = projRe.exec(sections.projects || ''))) {
    projects.push({
      name: htmlToText(m[1]),
      stack: htmlToText(m[2]).split(',').map((s) => s.trim()),
      bullets: lis(m[3]),
    });
  }

  const eduText = htmlToText(sections.education || '');
  const edu = sections.education || '';
  const education = {
    institution: htmlToText(edu.match(/<b>([\s\S]*?)<\/b>/i)?.[1] || ''),
    years: htmlToText([...edu.matchAll(/<b>([\s\S]*?)<\/b>/gi)][1]?.[1] || '').replace(/\s+-\s+/, ' to '),
    degree: (eduText.match(/B\.Tech[^\n]*?\)/) || [null])[0],
    cgpa: (eduText.match(/CGPA:\s*([\d.]+)/) || [])[1] || null,
    school: (eduText.match(/12th[\s\S]*$/) || [''])[0].trim(),
  };

  const achievements = lis(sections['achievements and leadership']);

  return {
    name,
    target: 'Backend, full-stack and software engineer roles (fresher, 0-2 years)',
    contact,
    summary,
    skills,
    experience,
    projects,
    education,
    achievements,
    source: 'resume.html',
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const html = fs.readFileSync(src, 'utf8');
  const profile = parseResume(html);
  const json = JSON.stringify(profile, null, 2) + '\n';
  if (/Pocket-\d+|Flat No|Sector-\d+/i.test(json)) throw new Error('Address leaked into profile; refusing to write');
  const dataDir = path.resolve(here, '../data');
  fs.writeFileSync(path.join(dataDir, 'profile.json'), json);
  fs.writeFileSync(path.join(dataDir, 'profile.example.json'), json);
  console.log(`Wrote data/profile.json and data/profile.example.json: ${profile.experience.length} roles, ${profile.projects.length} projects`);
}
