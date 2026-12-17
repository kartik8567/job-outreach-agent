-- Companies: one row per company domain (the dedupe key).
CREATE TABLE companies (
  id            BIGSERIAL PRIMARY KEY,
  name          TEXT NOT NULL,
  domain        TEXT NOT NULL UNIQUE,
  website       TEXT,
  careers_url   TEXT,
  linkedin_url  TEXT,
  github_url    TEXT,
  stage         TEXT NOT NULL DEFAULT 'found' CHECK (stage IN (
                  'found','researched','contact_found','no_contact','email_ready',
                  'drafted','sent','replied','interview','rejected','skipped','suppressed')),
  source        TEXT NOT NULL DEFAULT 'manual',
  notes         TEXT,
  last_error    TEXT,
  attempts      INT NOT NULL DEFAULT 0,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX companies_stage_idx ON companies(stage, created_at);

-- Job posts that made us interested in a company. Dedupe by URL.
CREATE TABLE job_posts (
  id            BIGSERIAL PRIMARY KEY,
  company_id    BIGINT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  url           TEXT NOT NULL UNIQUE,
  title         TEXT NOT NULL,
  location      TEXT,
  source        TEXT NOT NULL,
  match_reason  TEXT,
  description   TEXT,
  posted_at     TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX job_posts_company_idx ON job_posts(company_id);

-- Research brief. Every fact object inside carries a source_url.
CREATE TABLE research_briefs (
  company_id    BIGINT PRIMARY KEY REFERENCES companies(id) ON DELETE CASCADE,
  brief         JSONB NOT NULL,
  sources       JSONB NOT NULL DEFAULT '[]',
  dropped       JSONB NOT NULL DEFAULT '[]',
  model         TEXT,
  usage         JSONB,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Pages we fetched ourselves (public, robots.txt respected). Used as evidence for facts and contacts.
CREATE TABLE fetched_pages (
  id            BIGSERIAL PRIMARY KEY,
  company_id    BIGINT REFERENCES companies(id) ON DELETE CASCADE,
  url           TEXT NOT NULL,
  status        INT,
  title         TEXT,
  text          TEXT,
  emails        TEXT[] NOT NULL DEFAULT '{}',
  fetched_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (company_id, url)
);

-- Public contacts only. source_url is where the address was published.
CREATE TABLE contacts (
  id            BIGSERIAL PRIMARY KEY,
  company_id    BIGINT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  email         TEXT NOT NULL,
  name          TEXT,
  role          TEXT,
  source_url    TEXT NOT NULL,
  source_kind   TEXT NOT NULL,
  score         INT NOT NULL DEFAULT 0,
  is_primary    BOOLEAN NOT NULL DEFAULT false,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (company_id, email)
);

-- Emails: the first message and at most one follow-up per company.
CREATE TABLE emails (
  id              BIGSERIAL PRIMARY KEY,
  company_id      BIGINT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  kind            TEXT NOT NULL DEFAULT 'initial' CHECK (kind IN ('initial','followup')),
  parent_id       BIGINT REFERENCES emails(id) ON DELETE SET NULL,
  to_email        TEXT,
  subject         TEXT NOT NULL,
  body            TEXT NOT NULL,
  model           TEXT,
  version         INT NOT NULL DEFAULT 1,
  rules           JSONB,
  checker         JSONB,
  needs_review    BOOLEAN NOT NULL DEFAULT false,
  status          TEXT NOT NULL DEFAULT 'ready' CHECK (status IN ('ready','drafted','sent','replied')),
  gmail_draft_id  TEXT,
  gmail_message_id TEXT,
  gmail_thread_id TEXT,
  rfc_message_id  TEXT,
  drafted_at      TIMESTAMPTZ,
  sent_at         TIMESTAMPTZ,
  replied_at      TIMESTAMPTZ,
  reply_snippet   TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX emails_one_per_kind ON emails(company_id, kind);

-- Domains we must never draft to again.
CREATE TABLE suppression (
  domain        TEXT PRIMARY KEY,
  reason        TEXT NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE settings (
  key           TEXT PRIMARY KEY,
  value         JSONB NOT NULL,
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Encrypted OAuth refresh token (AES-256-GCM).
CREATE TABLE oauth_tokens (
  provider      TEXT PRIMARY KEY,
  account_email TEXT,
  enc_refresh_token TEXT NOT NULL,
  scopes        TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Postgres job queue (claimed with FOR UPDATE SKIP LOCKED).
CREATE TABLE jobs (
  id            BIGSERIAL PRIMARY KEY,
  type          TEXT NOT NULL,
  payload       JSONB NOT NULL DEFAULT '{}',
  status        TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','done','failed')),
  dedupe_key    TEXT UNIQUE,
  run_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  attempts      INT NOT NULL DEFAULT 0,
  max_attempts  INT NOT NULL DEFAULT 3,
  last_error    TEXT,
  result        JSONB,
  locked_at     TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at   TIMESTAMPTZ
);
CREATE INDEX jobs_ready_idx ON jobs(status, run_at);

-- Activity log shown on the company page.
CREATE TABLE events (
  id            BIGSERIAL PRIMARY KEY,
  company_id    BIGINT REFERENCES companies(id) ON DELETE CASCADE,
  kind          TEXT NOT NULL,
  detail        JSONB NOT NULL DEFAULT '{}',
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX events_company_idx ON events(company_id, created_at DESC);

-- Usage of paid APIs, for the cost readout.
CREATE TABLE api_usage (
  id            BIGSERIAL PRIMARY KEY,
  company_id    BIGINT REFERENCES companies(id) ON DELETE SET NULL,
  stage         TEXT NOT NULL,
  model         TEXT NOT NULL,
  input_tokens  INT NOT NULL DEFAULT 0,
  output_tokens INT NOT NULL DEFAULT 0,
  cache_read_tokens INT NOT NULL DEFAULT 0,
  web_searches  INT NOT NULL DEFAULT 0,
  web_fetches   INT NOT NULL DEFAULT 0,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Fake mailbox used only by the mock Gmail provider (tests + MOCK_MODE demo).
CREATE TABLE mock_gmail (
  id            TEXT PRIMARY KEY,
  draft_id      TEXT UNIQUE,
  thread_id     TEXT NOT NULL,
  labels        TEXT[] NOT NULL DEFAULT '{}',
  from_addr     TEXT NOT NULL,
  to_addr       TEXT NOT NULL,
  subject       TEXT,
  body          TEXT,
  rfc_message_id TEXT,
  raw_size      INT,
  has_attachment BOOLEAN NOT NULL DEFAULT false,
  internal_date TIMESTAMPTZ NOT NULL DEFAULT now()
);
