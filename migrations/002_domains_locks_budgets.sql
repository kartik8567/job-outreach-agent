-- 1. Companies found through job aggregators may not have a known domain yet. They wait in
--    "domain_unverified" (no research, no email) until the real company website is resolved or set by hand.
ALTER TABLE companies ALTER COLUMN domain DROP NOT NULL;
ALTER TABLE companies DROP CONSTRAINT IF EXISTS companies_stage_check;
ALTER TABLE companies ADD CONSTRAINT companies_stage_check CHECK (stage IN (
  'found','domain_unverified','researched','contact_found','no_contact','email_ready',
  'drafted','sent','replied','interview','rejected','skipped','suppressed'));
-- Without a domain, a company dedupes on its name.
CREATE UNIQUE INDEX IF NOT EXISTS companies_unverified_name_idx ON companies (lower(name)) WHERE domain IS NULL;

-- 2. Short-lived locks so two processes (worker and CLI) never research the same company or run
--    discovery at the same time and pay twice.
CREATE TABLE IF NOT EXISTS run_locks (
  name         TEXT PRIMARY KEY,
  owner        TEXT NOT NULL,
  locked_until TIMESTAMPTZ NOT NULL
);

-- 3. Prompt-cache writes are billed (1.25x input), so record them too.
ALTER TABLE api_usage ADD COLUMN IF NOT EXISTS cache_write_tokens INT NOT NULL DEFAULT 0;
