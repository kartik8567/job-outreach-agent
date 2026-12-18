-- 1. Sending from the dashboard. Only the owner's Send click sets send_requested_at; the worker sends nothing
--    without it. send_state moves queued -> sending -> sent (or failed / bounced) with a conditional UPDATE,
--    so two clicks or a retry can never send the same email twice.
ALTER TABLE emails ADD COLUMN IF NOT EXISTS send_state TEXT
  CHECK (send_state IN ('queued', 'sending', 'sent', 'failed', 'bounced'));
ALTER TABLE emails ADD COLUMN IF NOT EXISTS send_requested_at TIMESTAMPTZ;
ALTER TABLE emails ADD COLUMN IF NOT EXISTS send_scheduled_at TIMESTAMPTZ;
ALTER TABLE emails ADD COLUMN IF NOT EXISTS send_started_at TIMESTAMPTZ;
ALTER TABLE emails ADD COLUMN IF NOT EXISTS send_rfc_message_id TEXT;
ALTER TABLE emails ADD COLUMN IF NOT EXISTS send_error TEXT;
ALTER TABLE emails ADD COLUMN IF NOT EXISTS sent_via TEXT CHECK (sent_via IN ('app', 'gmail'));
ALTER TABLE emails ADD COLUMN IF NOT EXISTS bounced_at TIMESTAMPTZ;
-- Anything being sent must have been asked for by the owner.
ALTER TABLE emails DROP CONSTRAINT IF EXISTS emails_send_requested_check;
ALTER TABLE emails ADD CONSTRAINT emails_send_requested_check
  CHECK (send_state IS NULL OR send_state IN ('sent', 'bounced') OR send_requested_at IS NOT NULL);
-- A message id is sent at most once.
CREATE UNIQUE INDEX IF NOT EXISTS emails_send_rfc_idx ON emails(send_rfc_message_id) WHERE send_rfc_message_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS emails_send_state_idx ON emails(send_state, send_scheduled_at);

-- 2. Contacts: who the address belongs to. founder = a founder/CEO/CTO's own published address;
--    company = a company inbox (founders@, hello@, careers@ ...); person = another named person's address.
--    greet_name: the founder to greet by name when a company inbox is used.
ALTER TABLE contacts ADD COLUMN IF NOT EXISTS contact_type TEXT;
ALTER TABLE contacts ADD COLUMN IF NOT EXISTS greet_name TEXT;

-- Founders, CEOs and CTOs named on public pages (their own site, GitHub, job posts), with the page as proof.
CREATE TABLE IF NOT EXISTS company_people (
  id          BIGSERIAL PRIMARY KEY,
  company_id  BIGINT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  role        TEXT NOT NULL,
  source_url  TEXT NOT NULL,
  github_login TEXT,
  email       TEXT,
  email_source_url TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS company_people_name_idx ON company_people(company_id, lower(name));

-- 3. Resume tailored to the startup's field: which field was detected and one line on why the order changed.
ALTER TABLE resumes ADD COLUMN IF NOT EXISTS field TEXT;
ALTER TABLE resumes ADD COLUMN IF NOT EXISTS why TEXT;
