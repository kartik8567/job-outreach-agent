// Loaded with --import before any test file: tests always use mock providers and the test database.
process.env.MOCK_MODE = '1';
// The existing suites describe the deep (search) behaviour; the cost-mode tests pick free / lean explicitly.
process.env.RESEARCH_MODE = process.env.RESEARCH_MODE || 'deep';
process.env.ANTHROPIC_API_KEY = '';
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL || 'postgres://outreach:outreach@127.0.0.1:5649/outreach_test';
process.env.ADMIN_PASSWORD = 'test-password';
process.env.SESSION_SECRET = 'test-session-secret-0123456789abcdef0123456789';
process.env.TOKEN_ENC_KEY = '0f'.repeat(32);
process.env.RESUME_HTML_PATH = new URL('../fixtures/resume-base.html', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
process.env.RESUME_PDF_PATH = new URL('../fixtures/test-resume.pdf', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
process.env.PROFILE_PATH = new URL('../data/profile.example.json', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
process.env.FROM_EMAIL = 'kartik.example@gmail.com';
process.env.LOG_SILENT = '1';
// The older suites predate the ICP gate; they run with threshold 0 (hard skips still apply). ICP tests set 65.
process.env.ICP_THRESHOLD = process.env.ICP_THRESHOLD || '0';
process.env.PER_DOMAIN_DELAY_MS = '0';
process.env.TZ = 'Asia/Kolkata';
// Belt and braces: block real network access from the code under test.
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, opts) => {
  const u = String(url instanceof URL ? url.href : url?.url || url);
  if (/^http:\/\/127\.0\.0\.1:\d+\//.test(u)) return realFetch(url, opts); // the app under test
  throw new Error(`Network access blocked in tests: ${u}`);
};
