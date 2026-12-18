// Per-company tailored resume: built from the job post + research brief, validated against the base,
// rendered to PDF (<= 2 pages) and stored. Drafts and .eml exports attach it; Kartik can switch any
// company back to the base resume.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { query } from '../db/pool.js';
import { config } from '../config.js';
import { getSettings, logEvent } from '../lib/store.js';
import { loadBaseHtml, parseResume, renderResume } from './base.js';
import { tailorResume, validateTailored, MIN_PROJECTS, fieldText } from './tailor.js';
import { htmlToPdf } from './pdf.js';

export const MAX_PAGES = 2;

export function resumeFileName(companyName) {
  const safe = String(companyName || '').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40);
  return `Kartik_Resume${safe ? `_${safe}` : ''}.pdf`;
}

export function loadBase() {
  const html = loadBaseHtml();
  return { html, base: parseResume(html), hash: crypto.createHash('sha256').update(html).digest('hex').slice(0, 16) };
}

// The base PDF file Kartik keeps on disk (used when tailoring is off or fails).
export function baseAttachment() {
  const p = config.resumePdfPath;
  if (!fs.existsSync(p)) throw new Error(`Resume PDF not found at ${p}. Set RESUME_PDF_PATH.`);
  return { filename: process.env.RESUME_FILENAME || path.basename(p), content: fs.readFileSync(p), contentType: 'application/pdf' };
}

async function jobContext(companyId) {
  const { rows: [c] } = await query('SELECT id, name FROM companies WHERE id=$1', [companyId]);
  if (!c) throw new Error(`Company ${companyId} not found`);
  const { rows: posts } = await query('SELECT title, description FROM job_posts WHERE company_id=$1 ORDER BY created_at LIMIT 3', [companyId]);
  const { rows: [rb] } = await query('SELECT brief FROM research_briefs WHERE company_id=$1', [companyId]);
  return {
    company: c,
    jobTitle: posts[0]?.title || '',
    jobText: posts.map((p) => `${p.title}\n${p.description || ''}`).join('\n\n'),
    stack: (rb?.brief?.tech_stack || []).map((t) => t.name),
    // What the startup builds (research brief): decides which field's work goes first.
    about: fieldText(rb?.brief || {}),
  };
}

/**
 * Builds and stores the tailored resume for a company. Deterministic, no API calls.
 * Returns the stored row (without the PDF bytes).
 */
export async function buildTailoredResume(companyId, { render = true } = {}) {
  const ctx = await jobContext(companyId);
  const { base, hash } = loadBase();
  let { resume, changes, role, field, why } = tailorResume(base, ctx);
  const validation = validateTailored(base, resume);
  if (!validation.ok) throw new Error(`Tailored resume failed validation: ${validation.errors.join('; ')}`);

  let pdf = null;
  let pages = null;
  let error = null;
  if (render) {
    try {
      ({ pdf, pages } = await htmlToPdf(renderResume(resume)));
      // Never longer than the base: drop the least relevant project until it fits (never below the minimum).
      while (pages > MAX_PAGES && resume.projects.length > MIN_PROJECTS) {
        const dropped = resume.projects[resume.projects.length - 1];
        resume = { ...resume, projects: resume.projects.slice(0, -1) };
        changes = [...changes, { kind: 'projects', text: `Left out ${dropped.name} to stay within ${MAX_PAGES} pages` }];
        ({ pdf, pages } = await htmlToPdf(renderResume(resume)));
      }
      if (pages > MAX_PAGES) throw new Error(`Tailored resume is ${pages} pages`);
    } catch (err) {
      error = err.message;
      pdf = null;
    }
  }

  const tailored = {
    summary: resume.summary,
    skills: resume.skills.map((g) => ({ id: g.id, items: g.items.map((i) => i.id) })),
    experience: resume.experience.map((e) => ({ id: e.id, bullets: e.bullets.map((b) => b.id) })),
    projects: resume.projects.map((p) => p.id),
  };
  const fileName = resumeFileName(ctx.company.name);
  const { rows: [row] } = await query(
    `INSERT INTO resumes(company_id, role, tailored, changes, validation, file_name, pdf, pages, error, base_hash, field, why)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
     ON CONFLICT (company_id) DO UPDATE SET role=EXCLUDED.role, tailored=EXCLUDED.tailored, changes=EXCLUDED.changes,
       validation=EXCLUDED.validation, file_name=EXCLUDED.file_name, pdf=EXCLUDED.pdf, pages=EXCLUDED.pages,
       error=EXCLUDED.error, base_hash=EXCLUDED.base_hash, field=EXCLUDED.field, why=EXCLUDED.why, updated_at=now()
     RETURNING company_id, use_tailored, role, changes, validation, file_name, pages, error, field, why, updated_at`,
    [companyId, role, tailored, JSON.stringify(changes), validation, fileName, pdf, pages, error, hash, field, why],
  );
  await logEvent(companyId, 'resume_tailored', { changes: changes.length, pages, error });
  return row;
}

// The tailored PDF for a company without storing anything (used for samples). Same rules as buildTailoredResume.
export async function renderTailoredPdf(companyId) {
  const ctx = await jobContext(companyId);
  const { base } = loadBase();
  let { resume, changes, field, why } = tailorResume(base, ctx);
  const validation = validateTailored(base, resume);
  if (!validation.ok) throw new Error(`Tailored resume failed validation: ${validation.errors.join('; ')}`);
  let { pdf, pages } = await htmlToPdf(renderResume(resume));
  while (pages > MAX_PAGES && resume.projects.length > MIN_PROJECTS) {
    resume = { ...resume, projects: resume.projects.slice(0, -1) };
    ({ pdf, pages } = await htmlToPdf(renderResume(resume)));
  }
  if (pages > MAX_PAGES) throw new Error(`Tailored resume is ${pages} pages`);
  return { pdf, pages, changes, field, why, fileName: resumeFileName(ctx.company.name), projects: resume.projects.map((p) => p.name), skills: resume.skills.map((g) => `${g.label}: ${g.items.slice(0, 4).map((i) => i.text).join(', ')}`) };
}

// Rebuilds the full tailored structure from the stored ids (always from the current base resume).
export function applyStored(base, tailored) {
  const skillGroup = (g) => {
    const bg = base.skills.find((b) => b.id === g.id);
    return bg && { ...bg, items: g.items.map((id) => bg.items.find((i) => i.id === id)).filter(Boolean) };
  };
  return {
    ...base,
    summary: tailored.summary,
    skills: tailored.skills.map(skillGroup).filter(Boolean),
    experience: tailored.experience.map((e) => {
      const be = base.experience.find((b) => b.id === e.id);
      return be && { ...be, bullets: e.bullets.map((id) => be.bullets.find((b) => b.id === id)).filter(Boolean) };
    }).filter(Boolean),
    projects: tailored.projects.map((id) => base.projects.find((p) => p.id === id)).filter(Boolean),
  };
}

export async function getResumeRow(companyId, { withPdf = false } = {}) {
  const { rows: [r] } = await query(
    `SELECT company_id, use_tailored, role, tailored, changes, validation, file_name, pages, error, base_hash, field, why, updated_at
       ${withPdf ? ', pdf' : ''} FROM resumes WHERE company_id=$1`, [companyId]);
  return r || null;
}

// HTML preview of what will be attached (tailored or base).
export async function resumePreviewHtml(companyId) {
  const { base, html } = loadBase();
  const row = await getResumeRow(companyId);
  if (!row || !row.use_tailored) return html;
  return renderResume(applyStored(base, row.tailored));
}

export async function setUseTailored(companyId, useTailored) {
  const { rowCount } = await query('UPDATE resumes SET use_tailored=$2, updated_at=now() WHERE company_id=$1', [companyId, !!useTailored]);
  const existing = rowCount ? await getResumeRow(companyId) : null;
  if (useTailored && (!rowCount || !existing?.tailored?.skills)) await buildTailoredResume(companyId);
  else if (!rowCount) {
    const { rows: [c] } = await query('SELECT name FROM companies WHERE id=$1', [companyId]);
    await query(
      `INSERT INTO resumes(company_id, use_tailored, tailored, file_name) VALUES ($1, false, '{}', $2)`,
      [companyId, resumeFileName(c?.name)]);
  }
  await logEvent(companyId, 'resume_choice', { tailored: !!useTailored });
  return getResumeRow(companyId);
}

/**
 * The PDF to attach for a company's email. Tailored when the setting is on and Kartik has not switched
 * this company back to the base; built on demand if missing. Any failure falls back to the base PDF.
 */
export async function attachmentFor(companyId) {
  const settings = await getSettings();
  let row = await getResumeRow(companyId, { withPdf: true });
  if (settings.tailorResume && (!row || (row.use_tailored && !row.pdf && !row.error))) {
    try {
      await buildTailoredResume(companyId);
      row = await getResumeRow(companyId, { withPdf: true });
    } catch (err) {
      await logEvent(companyId, 'resume_error', { error: err.message });
    }
  }
  if (settings.tailorResume && row?.use_tailored && row.pdf) {
    return { filename: row.file_name, content: row.pdf, contentType: 'application/pdf', tailored: true };
  }
  return { ...baseAttachment(), tailored: false };
}
