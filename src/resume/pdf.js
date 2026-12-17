// Renders resume HTML to PDF with headless Chromium (installed in the app image; Chrome or Edge on a
// developer machine). No network: the page is a local file with inline CSS.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

const CANDIDATES = [
  '/usr/bin/chromium-browser', '/usr/bin/chromium', '/usr/bin/google-chrome',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].filter(Boolean);

export function findChromium() {
  if (process.env.CHROMIUM_PATH) return process.env.CHROMIUM_PATH; // explicit choice wins, even if broken
  return CANDIDATES.find((p) => fs.existsSync(p)) || null;
}

// Number of pages in a PDF produced by Chromium (counts page objects, not the page tree).
export function pdfPageCount(buf) {
  const s = Buffer.isBuffer(buf) ? buf.toString('latin1') : String(buf);
  return (s.match(/\/Type\s*\/Page(?![a-zA-Z])/g) || []).length;
}

export async function htmlToPdf(html, { timeoutMs = 60_000 } = {}) {
  const bin = findChromium();
  if (!bin) throw new Error('No Chromium found to render the resume PDF (set CHROMIUM_PATH)');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'resume-'));
  const input = path.join(dir, 'resume.html');
  const output = path.join(dir, 'resume.pdf');
  fs.writeFileSync(input, html);
  try {
    await run(bin, [
      '--headless=new', '--disable-gpu', '--no-sandbox', '--no-first-run', '--no-default-browser-check',
      '--disable-extensions', '--disable-dev-shm-usage', '--hide-scrollbars', '--mute-audio',
      `--user-data-dir=${path.join(dir, 'profile')}`, '--no-pdf-header-footer', '--print-to-pdf-no-header',
      `--print-to-pdf=${output}`, `file://${input.replace(/\\/g, '/').replace(/^([A-Za-z]):/, '/$1:')}`,
    ], { timeout: timeoutMs, windowsHide: true });
    if (!fs.existsSync(output)) throw new Error('Chromium did not write a PDF');
    const pdf = fs.readFileSync(output);
    return { pdf, pages: pdfPageCount(pdf) };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
