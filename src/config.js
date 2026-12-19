// Central configuration. Everything comes from environment variables; nothing is read from disk here.
import dns from 'node:dns';
import net from 'node:net';
// Docker has no IPv6 route. Sites behind CloudFront and others list many IPv6 addresses, and racing them with
// 250 ms attempts timed out before the IPv4 connect finished. Connect to the first IPv4 address instead.
dns.setDefaultResultOrder('ipv4first');
net.setDefaultAutoSelectFamily(false);
import { DEFAULT_ICP_RULES } from './lib/icp-rules.js';

const env = process.env;

const int = (v, d) => {
  const n = Number.parseInt(v ?? '', 10);
  return Number.isFinite(n) ? n : d;
};

export const HAIKU = 'claude-haiku-5-5';
export const SONNET = 'claude-sonnet-5-5';

export const MODEL_PRESETS = {
  'all-haiku': { discover: HAIKU, research: HAIKU, writer: HAIKU, checker: HAIKU },
  'sonnet-writing': { discover: HAIKU, research: HAIKU, writer: SONNET, checker: SONNET },
};

// Research depth. Web search is the main cost ($10 per 1,000 searches = $0.01 each), so the default is
// `free`: no searches at all. Research reads the company's own pages (our free crawler, plus a couple of
// Claude web fetches on the company's domain or GitHub, which cost only tokens).
//   free: 0 searches anywhere (research and discovery).
//   lean: at most 1 search per company, and only when the company's own pages give fewer than
//         LEAN_MIN_SITE_FACTS dated or specific facts; discovery searches once, only on a thin day.
//   deep: the original behaviour (MAX_SEARCHES_PER_COMPANY per company, DISCOVER_MAX_SEARCHES per day).
export const RESEARCH_MODES = ['free', 'lean', 'deep'];
const envMode = String(env.RESEARCH_MODE || '').trim().toLowerCase();

export const config = {
  port: int(env.PORT, 8209),
  databaseUrl: env.DATABASE_URL || 'postgres://outreach:outreach@127.0.0.1:5649/outreach',
  publicBaseUrl: (env.PUBLIC_BASE_URL || 'http://localhost:8209').replace(/\/$/, ''),
  anthropicApiKey: env.ANTHROPIC_API_KEY || '',
  // Mock mode is on when asked for, or whenever there is no API key: the app never calls real APIs by accident.
  mockMode: env.MOCK_MODE === '1' || env.MOCK_MODE === 'true' || !env.ANTHROPIC_API_KEY,
  adminPassword: env.ADMIN_PASSWORD || '',
  sessionSecret: env.SESSION_SECRET || '',
  tokenEncKey: env.TOKEN_ENC_KEY || '',
  cookieSecure: env.COOKIE_SECURE === 'true',
  google: {
    clientId: env.GOOGLE_OAUTH_CLIENT_ID || '',
    clientSecret: env.GOOGLE_OAUTH_CLIENT_SECRET || '',
    scopes: [
      'https://www.googleapis.com/auth/gmail.compose',
      'https://www.googleapis.com/auth/gmail.readonly',
    ],
  },
  resumePdfPath: env.RESUME_PDF_PATH || 'C:/Users/Kartik/OneDrive/Desktop/Kartik Resume/Kartik_Resume.pdf',
  fromName: env.FROM_NAME || 'Kartik Kuhar',
  fromEmail: env.FROM_EMAIL || 'kartik.example@gmail.com',
  profilePath: env.PROFILE_PATH || '',
  tz: env.TZ || 'Asia/Kolkata',
  defaults: {
    // 25 a day by default: 15 from job posts (track "job") and 10 recently funded startups (track "funded").
    dailyLimit: int(env.DAILY_LIMIT, 25),
    fundedPerDay: int(env.FUNDED_PER_DAY, 10),
    // Job-alert emails read from Gmail (read-only). Keys: see src/sources/alerts.js.
    alertPlatforms: ['linkedin', 'naukri', 'internshala', 'wellfound', 'instahyre', 'cutshort', 'indeed'],
    scheduleTime: env.SCHEDULE_TIME || '09:00',
    followupDays: int(env.FOLLOWUP_DAYS, 6),
    // Attach a resume tailored to each job post (reordered and selected from the base resume only).
    tailorResume: env.TAILOR_RESUME !== '0',
    // Spend guide rails shown on the dashboard (USD). The monthly figure defaults to the prepaid credit.
    dailyBudgetUsd: Number(env.DAILY_BUDGET_USD || 0.3),
    monthlyBudgetUsd: Number(env.MONTHLY_BUDGET_USD || 9),
    models: {
      discover: env.MODEL_DISCOVER || HAIKU,
      research: env.MODEL_RESEARCH || HAIKU,
      writer: env.MODEL_WRITER || HAIKU,
      checker: env.MODEL_CHECKER || HAIKU,
    },
    researchMode: RESEARCH_MODES.includes(envMode) ? envMode : 'free',
    targetRoles: ['Backend Developer', 'Full-Stack Developer', 'Software Engineer', 'SDE 1', 'Node.js Developer', 'Python Developer'],
    locations: ['Gurugram', 'Noida', 'Delhi', 'Bengaluru', 'Remote (India)'],
    // Sending (only when Kartik presses Send). Daily cap; null = the default (send.defaultCap, 25).
    sendCapPerDay: null,
    // Optional warm-up schedule (5, then 10, then 15 a day from the first send). Off unless he turns it on.
    sendWarmup: false,
    // Set when a bounce or delivery failure is seen; sending stays paused until he resumes it in Settings.
    sendPaused: null,
    // ICP + credibility score (0-100): a company is researched and written to only at or above this score.
    icpThreshold: int(env.ICP_THRESHOLD, 65),
    // Keyword lists behind the score and the auto-skip reasons (editable in Settings).
    icpRules: DEFAULT_ICP_RULES,
    // "Allow 1 search to find a website". null = by research depth: on in lean and deep, off in free.
    allowWebsiteSearch: null,
  },
  send: {
    // At least this long between two sends; a Send pressed sooner is queued for the next slot.
    gapMinutes: Number(env.SEND_GAP_MINUTES || 4),
    // Warm-up: per-day cap by week, counted from the first real send.
    warmup: [5, 10, 15],
    // Owner decision: 25 a day by default, and the dashboard accepts up to 25.
    defaultCap: int(env.SEND_CAP_PER_DAY, 25),
    hardMaxFromDashboard: Math.max(25, int(env.SEND_HARD_MAX, 25)),
  },
  limits: {
    maxSearchesPerCompany: int(env.MAX_SEARCHES_PER_COMPANY, 3),
    maxFetchesPerCompany: int(env.MAX_FETCHES_PER_COMPANY, 6),
    // Each page Claude web-fetches during research is cut to this many tokens.
    webFetchMaxContentTokens: int(env.WEB_FETCH_MAX_CONTENT_TOKENS, 3000),
    discoverMaxSearches: int(env.DISCOVER_MAX_SEARCHES ?? env.MAX_DISCOVERY_SEARCHES, 3),
    // Free / lean modes: Claude may web-fetch at most this many extra pages per company (own domain or GitHub).
    cheapFetchesPerCompany: int(env.CHEAP_FETCHES_PER_COMPANY, 2),
    // Lean mode searches only when the company's own pages give fewer facts than this.
    leanMinSiteFacts: int(env.LEAN_MIN_SITE_FACTS, 2),
    // Lean mode: discovery spends its one search only when fewer new companies than this were found today.
    leanDiscoverMinNew: int(env.LEAN_DISCOVER_MIN_NEW, 5),
    // Job-alert emails the code parser cannot read: at most this many cheap Haiku extraction calls per run.
    alertLlmFallbacksPerRun: int(env.ALERT_LLM_FALLBACKS_PER_RUN, 3),
    // Haiku 5.5 pricing steps up above 100k prompt tokens; we stay well below.
    maxPromptChars: int(env.MAX_PROMPT_CHARS, 120_000),
    perDomainDelayMs: int(env.PER_DOMAIN_DELAY_MS, 2000),
    // ICP check: at most this many small Haiku calls a day, only for companies whose site text is ambiguous.
    icpLlmPerDay: int(env.ICP_LLM_PER_DAY, 10),
    // Website finding: at most 1 search per company, and at most this many a day.
    websiteSearchesPerDay: int(env.WEBSITE_SEARCHES_PER_DAY, 5),
  },
  // Emails Kartik edited and approved, used as voice examples in the writer prompt (gap idea, software angle).
  styleExampleEmailIds: String(env.STYLE_EXAMPLE_EMAIL_IDS || '5,11').split(',').map(Number).filter(Number.isInteger),
  userAgent: 'Mozilla/5.0 (compatible; JobResearchBot/1.0; personal job research)',
};

// Search caps for one research mode. MAX_SEARCHES_PER_COMPANY / DISCOVER_MAX_SEARCHES stay the hard ceiling.
// searchesPerDay = research searches across all companies today (null: only the per-company cap applies).
export function modeCaps(mode, { dailyLimit = config.defaults.dailyLimit } = {}) {
  const m = RESEARCH_MODES.includes(mode) ? mode : 'free';
  const L = config.limits;
  if (m === 'deep') return { mode: m, searchesPerCompany: L.maxSearchesPerCompany, searchesPerDay: null, discoverSearchesPerDay: L.discoverMaxSearches };
  if (m === 'lean') {
    const per = Math.min(1, L.maxSearchesPerCompany);
    return { mode: m, searchesPerCompany: per, searchesPerDay: per * Math.max(1, dailyLimit), discoverSearchesPerDay: Math.min(1, L.discoverMaxSearches) };
  }
  return { mode: m, searchesPerCompany: 0, searchesPerDay: 0, discoverSearchesPerDay: 0 };
}

export function assertServerSecrets() {
  const missing = [];
  if (!config.adminPassword) missing.push('ADMIN_PASSWORD');
  if (!config.sessionSecret || config.sessionSecret.length < 32) missing.push('SESSION_SECRET (32+ chars)');
  if (missing.length) throw new Error(`Missing required env: ${missing.join(', ')}`);
}
