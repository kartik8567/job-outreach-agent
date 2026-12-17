// Central configuration. Everything comes from environment variables; nothing is read from disk here.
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
    dailyLimit: int(env.DAILY_LIMIT, 5),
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
    targetRoles: ['Backend Developer', 'Full-Stack Developer', 'Software Engineer', 'SDE 1', 'Node.js Developer', 'Python Developer'],
    locations: ['Gurugram', 'Noida', 'Delhi', 'Bengaluru', 'Remote (India)'],
  },
  limits: {
    maxSearchesPerCompany: int(env.MAX_SEARCHES_PER_COMPANY, 3),
    maxFetchesPerCompany: int(env.MAX_FETCHES_PER_COMPANY, 6),
    webFetchMaxContentTokens: int(env.WEB_FETCH_MAX_CONTENT_TOKENS, 6000),
    // Haiku 5.5 pricing steps up above 100k prompt tokens; we stay well below.
    maxPromptChars: int(env.MAX_PROMPT_CHARS, 120_000),
    perDomainDelayMs: int(env.PER_DOMAIN_DELAY_MS, 2000),
  },
  userAgent: 'Mozilla/5.0 (compatible; JobResearchBot/1.0; personal job research)',
};

export function assertServerSecrets() {
  const missing = [];
  if (!config.adminPassword) missing.push('ADMIN_PASSWORD');
  if (!config.sessionSecret || config.sessionSecret.length < 32) missing.push('SESSION_SECRET (32+ chars)');
  if (missing.length) throw new Error(`Missing required env: ${missing.join(', ')}`);
}
