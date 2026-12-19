// Shared data helpers: settings, activity events, usage, suppression, stage moves.
import { randomUUID } from 'node:crypto';
import { query } from '../db/pool.js';
import { config, MODEL_PRESETS, RESEARCH_MODES } from '../config.js';
import { normalizeDomain } from './domain.js';
import { ICP_RULE_KEYS, DEFAULT_ICP_RULES, cleanRuleList, rulesFrom } from './icp-rules.js';

export const ALERT_PLATFORM_KEYS = ['linkedin', 'naukri', 'internshala', 'wellfound', 'instahyre', 'cutshort', 'indeed'];

export async function logEvent(companyId, kind, detail = {}) {
  await query('INSERT INTO events(company_id, kind, detail) VALUES ($1,$2,$3)', [companyId, kind, detail]);
}

export async function setStage(companyId, stage, extra = {}) {
  await query(
    `UPDATE companies SET stage=$2, last_error=$3, updated_at=now() WHERE id=$1`,
    [companyId, stage, extra.error ?? null],
  );
  await logEvent(companyId, 'stage', { stage, ...extra });
}

export async function recordUsage(row) {
  await query(
    `INSERT INTO api_usage(company_id, stage, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, web_searches, web_fetches)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [row.companyId ?? null, row.stage, row.model, row.input_tokens || 0, row.output_tokens || 0,
      row.cache_read_input_tokens || 0, row.cache_creation_input_tokens || 0, row.web_searches || 0, row.web_fetches || 0],
  );
}

// Web searches / fetches already paid for. Budgets are enforced across every call (retries and
// repeated runs included), not per request.
export async function usedTools({ companyId = null, stage, sinceToday = false, tz = 'Asia/Kolkata' }) {
  const { rows: [r] } = await query(
    `SELECT COALESCE(SUM(web_searches),0)::int AS searches, COALESCE(SUM(web_fetches),0)::int AS fetches
     FROM api_usage WHERE stage = $1 AND ($2::bigint IS NULL OR company_id = $2)
       AND ($3::boolean = false OR (created_at AT TIME ZONE $4)::date = (now() AT TIME ZONE $4)::date)`,
    [stage, companyId, sinceToday, tz],
  );
  return r;
}

// Lock with expiry (a crashed holder cannot block forever). Each acquisition has its own owner token, so
// it also keeps two callers in the same process apart.
export async function tryLock(name, ttlSeconds = 1200) {
  const owner = `${process.env.SERVICE_NAME || 'cli'}:${process.pid}:${randomUUID()}`;
  const { rows } = await query(
    `INSERT INTO run_locks(name, owner, locked_until) VALUES ($1, $2, now() + make_interval(secs => $3))
     ON CONFLICT (name) DO UPDATE SET owner = EXCLUDED.owner, locked_until = EXCLUDED.locked_until
       WHERE run_locks.locked_until < now()
     RETURNING owner`,
    [name, owner, ttlSeconds],
  );
  return rows.length ? owner : null;
}
export async function unlock(name, owner) {
  await query('DELETE FROM run_locks WHERE name=$1 AND owner=$2', [name, owner]);
}
export async function withLock(name, fn, { ttlSeconds = 1200, onBusy = () => null } = {}) {
  const owner = await tryLock(name, ttlSeconds);
  if (!owner) return onBusy();
  try { return await fn(); } finally { await unlock(name, owner); }
}

// ---- settings (DB overrides env defaults)
export const SETTING_KEYS = ['dailyLimit', 'targetRoles', 'locations', 'models', 'scheduleTime', 'followupDays', 'tailorResume', 'dailyBudgetUsd', 'monthlyBudgetUsd', 'researchMode', 'fundedPerDay', 'alertPlatforms', 'sendCapPerDay', 'sendWarmup', 'sendPaused', 'icpThreshold', 'icpRules', 'allowWebsiteSearch'];

export async function getSettings() {
  const { rows } = await query('SELECT key, value FROM settings');
  const s = structuredClone(config.defaults);
  for (const r of rows) {
    if (r.key === 'models') s.models = { ...s.models, ...r.value };
    else if (r.key === 'icpRules') s.icpRules = rulesFrom(r.value);
    else if (SETTING_KEYS.includes(r.key)) s[r.key] = r.value;
  }
  // Effective value of the website-search toggle (null = by research depth).
  s.websiteSearchOn = s.allowWebsiteSearch == null ? s.researchMode !== 'free' : !!s.allowWebsiteSearch;
  return s;
}

export async function saveSettings(patch) {
  const clean = {};
  if (patch.preset && MODEL_PRESETS[patch.preset]) clean.models = MODEL_PRESETS[patch.preset];
  if (patch.models && typeof patch.models === 'object') {
    clean.models = {};
    for (const k of ['discover', 'research', 'writer', 'checker']) {
      const v = String(patch.models[k] || '').trim();
      if (/^claude-[a-z0-9-]+$/.test(v)) clean.models[k] = v;
    }
  }
  if (patch.dailyLimit != null) {
    const n = Number(patch.dailyLimit);
    if (!Number.isInteger(n) || n < 0 || n > 50) throw new Error('Companies per day must be a whole number from 0 to 50');
    clean.dailyLimit = n;
  }
  if (patch.alertPlatforms != null) {
    const list = (Array.isArray(patch.alertPlatforms) ? patch.alertPlatforms : String(patch.alertPlatforms).split(','))
      .map((x) => String(x).trim().toLowerCase()).filter(Boolean);
    const bad = list.filter((x) => !ALERT_PLATFORM_KEYS.includes(x));
    if (bad.length) throw new Error(`Unknown alert platform: ${bad.join(', ')}`);
    clean.alertPlatforms = [...new Set(list)];
  }
  if (patch.fundedPerDay != null) {
    const n = Number(patch.fundedPerDay);
    if (!Number.isInteger(n) || n < 0 || n > 50) throw new Error('Recently funded per day must be a whole number from 0 to 50');
    clean.fundedPerDay = n;
  }
  if (patch.sendCapPerDay !== undefined) {
    // Up to send.hardMaxFromDashboard (25); empty means the default.
    if (patch.sendCapPerDay === null || patch.sendCapPerDay === '' || patch.sendCapPerDay === 'auto') clean.sendCapPerDay = null;
    else {
      const n = Number(patch.sendCapPerDay);
      if (!Number.isInteger(n) || n < 0) throw new Error('Your daily limit must be a whole number, for example 25');
      if (n > config.send.hardMaxFromDashboard) throw new Error(`Your daily limit can be at most ${config.send.hardMaxFromDashboard} emails a day`);
      clean.sendCapPerDay = n;
    }
  }
  if (patch.sendWarmup !== undefined) {
    if (typeof patch.sendWarmup !== 'boolean' && patch.sendWarmup !== null) throw new Error('Warm-up must be on or off');
    clean.sendWarmup = !!patch.sendWarmup;
  }
  if (patch.followupDays != null) {
    const n = Number(patch.followupDays);
    if (!Number.isInteger(n) || n < 2 || n > 30) throw new Error('Follow up after must be a whole number of days from 2 to 30');
    clean.followupDays = n;
  }
  if (patch.scheduleTime != null) {
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(patch.scheduleTime)) throw new Error('Daily run time must look like 09:00 (24-hour clock)');
    clean.scheduleTime = patch.scheduleTime;
  }
  if (patch.researchMode != null) {
    const m = String(patch.researchMode).trim().toLowerCase();
    if (!RESEARCH_MODES.includes(m)) throw new Error('Research depth must be free, lean or deep');
    clean.researchMode = m;
  }
  if (patch.icpThreshold != null) {
    const n = Number(patch.icpThreshold);
    if (!Number.isInteger(n) || n < 0 || n > 100) throw new Error('Research only at or above must be a whole number from 0 to 100');
    clean.icpThreshold = n;
  }
  if (patch.allowWebsiteSearch !== undefined) {
    clean.allowWebsiteSearch = patch.allowWebsiteSearch === null || patch.allowWebsiteSearch === 'auto' ? null : patch.allowWebsiteSearch === true || patch.allowWebsiteSearch === 'true';
  }
  if (patch.icpRules !== undefined) {
    if (patch.icpRules === null || patch.icpRules === 'default') clean.icpRules = DEFAULT_ICP_RULES;
    else {
      if (typeof patch.icpRules !== 'object') throw new Error('ICP rules must be lists of words');
      const cur = (await getSettings()).icpRules;
      clean.icpRules = {};
      for (const k of ICP_RULE_KEYS) clean.icpRules[k] = patch.icpRules[k] !== undefined ? cleanRuleList(patch.icpRules[k]) : cur[k];
      const bad = Object.keys(patch.icpRules).filter((k) => !ICP_RULE_KEYS.includes(k));
      if (bad.length) throw new Error(`Unknown ICP rule list: ${bad.join(', ')}`);
    }
  }
  if (patch.tailorResume != null) clean.tailorResume = patch.tailorResume === true || patch.tailorResume === 'true';
  for (const k of ['dailyBudgetUsd', 'monthlyBudgetUsd']) {
    if (patch[k] != null) {
      const n = Number(patch[k]);
      if (!Number.isFinite(n) || n < 0 || n > 1000) throw new Error('Budgets must be a number between $0 and $1000');
      clean[k] = Math.round(n * 100) / 100;
    }
  }
  for (const k of ['targetRoles', 'locations']) {
    if (patch[k] != null) {
      const arr = (Array.isArray(patch[k]) ? patch[k] : String(patch[k]).split(/\n|,/))
        .map((x) => String(x).trim()).filter(Boolean).slice(0, 30);
      if (!arr.length) throw new Error(`${k === 'targetRoles' ? 'Target roles' : 'Locations'} cannot be empty: add at least one line`);
      clean[k] = arr;
    }
  }
  for (const [key, value] of Object.entries(clean)) {
    await query(
      `INSERT INTO settings(key, value) VALUES ($1,$2)
       ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_at=now()`,
      [key, JSON.stringify(value)],
    );
  }
  return getSettings();
}

// ---- suppression
export async function isSuppressed(domainOrEmail) {
  const d = normalizeDomain(String(domainOrEmail).split('@').pop());
  if (!d) return false;
  const { rowCount } = await query('SELECT 1 FROM suppression WHERE domain=$1', [d]);
  return rowCount > 0;
}

export async function suppress(domainOrEmail, reason) {
  const d = normalizeDomain(String(domainOrEmail).split('@').pop());
  if (!d) return null;
  await query(
    `INSERT INTO suppression(domain, reason) VALUES ($1,$2) ON CONFLICT (domain) DO NOTHING`,
    [d, reason],
  );
  const { rows } = await query(
    `UPDATE companies SET stage = CASE WHEN stage IN ('interview','rejected','replied') THEN stage ELSE 'suppressed' END,
       updated_at=now() WHERE domain=$1 RETURNING id`,
    [d],
  );
  for (const r of rows) await logEvent(r.id, 'suppressed', { domain: d, reason });
  return d;
}
