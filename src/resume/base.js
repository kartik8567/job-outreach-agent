// The base resume: parsed from Kartik's own resume.html into a structure with stable ids, and rendered
// back to the same HTML/CSS. Tailoring (tailor.js) only reorders and selects items of this structure.
// The contact block, education and achievements are kept as the original HTML, untouched.
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';
import { decodeEntities } from '../lib/html.js';

const text = (html) => decodeEntities(String(html || '').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
export const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function resumeHtmlPath() {
  return process.env.RESUME_HTML_PATH || path.join(path.dirname(config.resumePdfPath), 'resume.html');
}

export function loadBaseHtml() {
  const p = resumeHtmlPath();
  if (!fs.existsSync(p)) throw new Error(`Base resume not found at ${p}. Set RESUME_HTML_PATH.`);
  return fs.readFileSync(p, 'utf8');
}

// Splits "AWS (EC2, S3), Docker, Kubernetes (basics)" on commas outside brackets.
export function splitTopLevel(s) {
  const out = [];
  let depth = 0;
  let cur = '';
  for (const ch of s) {
    if (ch === '(') depth++;
    if (ch === ')') depth = Math.max(0, depth - 1);
    if (ch === ',' && depth === 0) { if (cur.trim()) out.push(cur.trim()); cur = ''; } else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

// Returns the HTML between <h2>title</h2> and the next <h2> (or </body>).
function section(html, title) {
  const re = new RegExp(`<h2>\\s*${title}[^<]*</h2>([\\s\\S]*?)(?=<h2>|</body>)`, 'i');
  return html.match(re)?.[1] ?? null;
}

export function parseResume(html) {
  const style = html.match(/<style>([\s\S]*?)<\/style>/i)?.[1] ?? '';
  const name = text(html.match(/<h1>([\s\S]*?)<\/h1>/i)?.[1]);
  const contactHtml = html.match(/<div class="contact">([\s\S]*?)<\/div>/i)?.[1]?.trim() ?? '';

  const summary = text(section(html, 'Summary')?.match(/<p>([\s\S]*?)<\/p>/i)?.[1]);

  const skills = [...(section(html, 'Skills') || '').matchAll(/<li>\s*<b>([\s\S]*?):?\s*<\/b>([\s\S]*?)<\/li>/gi)].map((m, i) => ({
    id: `sk${i}`,
    label: text(m[1]).replace(/:$/, ''),
    items: splitTopLevel(text(m[2])).map((t, j) => ({ id: `sk${i}.${j}`, text: t })),
  }));

  const experience = [];
  const expHtml = section(html, 'Experience') || '';
  for (const m of expHtml.matchAll(/<div class="row"><b>([\s\S]*?)<\/b><b>([\s\S]*?)<\/b><\/div>\s*<div class="sub">([\s\S]*?)<\/div>\s*<ul>([\s\S]*?)<\/ul>/gi)) {
    const i = experience.length;
    experience.push({
      id: `ex${i}`, org: text(m[1]), dates: text(m[2]), role: text(m[3]),
      bullets: [...m[4].matchAll(/<li>([\s\S]*?)<\/li>/gi)].map((b, j) => ({ id: `ex${i}.${j}`, text: text(b[1]) })),
    });
  }

  const projects = [];
  const projHtml = section(html, 'Projects') || '';
  for (const m of projHtml.matchAll(/<div class="row"><span><b>([\s\S]*?)<\/b>\s*(?:&nbsp;)?\s*<span class="stack">([\s\S]*?)<\/span><\/span><\/div>\s*<ul>([\s\S]*?)<\/ul>/gi)) {
    const i = projects.length;
    projects.push({
      id: `pr${i}`, name: text(m[1]), stack: text(m[2]),
      bullets: [...m[3].matchAll(/<li>([\s\S]*?)<\/li>/gi)].map((b, j) => ({ id: `pr${i}.${j}`, text: text(b[1]) })),
    });
  }

  // Remaining sections (Education, Achievements...) are kept verbatim, in order.
  const tail = [];
  for (const m of html.matchAll(/<h2>([\s\S]*?)<\/h2>([\s\S]*?)(?=<h2>|<\/body>)/gi)) {
    const title = text(m[1]);
    if (!/^(summary|skills|experience|projects)$/i.test(title)) tail.push({ title, html: m[2].trim() });
  }

  if (!name || !summary || !skills.length || !experience.length || !projects.length) {
    throw new Error('Could not read the base resume: expected a name, Summary, Skills, Experience and Projects');
  }
  return { style, name, contactHtml, summary, skills, experience, projects, tail };
}

// Renders a resume structure with the base resume's own CSS and markup.
export function renderResume(r) {
  const li = (t) => `  <li>${esc(t)}</li>`;
  const parts = [
    '<!DOCTYPE html>', '<html lang="en">', '<head>', '<meta charset="utf-8">', `<title>${esc(r.name)} - Resume</title>`,
    `<style>${r.style}</style>`, '</head>', '<body>', '',
    `<h1>${esc(r.name)}</h1>`, `<div class="contact">\n  ${r.contactHtml}\n</div>`, '',
    '<h2>Summary</h2>', `<p>${esc(r.summary)}</p>`, '',
    '<h2>Skills</h2>', '<ul>', ...r.skills.map((g) => `  <li><b>${esc(g.label)}:</b> ${esc(g.items.map((x) => x.text).join(', '))}</li>`), '</ul>', '',
    '<h2>Experience</h2>', '',
    ...r.experience.flatMap((e) => [
      `<div class="row"><b>${esc(e.org)}</b><b>${esc(e.dates)}</b></div>`, `<div class="sub">${esc(e.role)}</div>`,
      '<ul>', ...e.bullets.map((b) => li(b.text)), '</ul>', '',
    ]),
    '<h2>Projects</h2>', '',
    ...r.projects.flatMap((p) => [
      `<div class="row"><span><b>${esc(p.name)}</b> &nbsp;<span class="stack">${esc(p.stack)}</span></span></div>`,
      '<ul>', ...p.bullets.map((b) => li(b.text)), '</ul>', '',
    ]),
    ...r.tail.flatMap((t) => [`<h2>${esc(t.title)}</h2>`, t.html, '']),
    '</body>', '</html>', '',
  ];
  return parts.join('\n');
}

// Visible text of a rendered resume, for comparisons.
export function resumeText(html) {
  return text(String(html).replace(/<style>[\s\S]*?<\/style>/i, '').replace(/<title>[\s\S]*?<\/title>/i, ''));
}
