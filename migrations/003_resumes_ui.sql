-- Tailored resume per company: the structure (ids into the base resume), what changed, and the PDF.
CREATE TABLE IF NOT EXISTS resumes (
  company_id    BIGINT PRIMARY KEY REFERENCES companies(id) ON DELETE CASCADE,
  use_tailored  BOOLEAN NOT NULL DEFAULT true,
  role          TEXT,
  tailored      JSONB NOT NULL,
  changes       JSONB NOT NULL DEFAULT '[]',
  validation    JSONB NOT NULL DEFAULT '{}',
  file_name     TEXT NOT NULL,
  pdf           BYTEA,
  pages         INT,
  error         TEXT,
  base_hash     TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Liveness of the worker process, so the dashboard can say whether queued work will run.
CREATE TABLE IF NOT EXISTS heartbeats (
  name     TEXT PRIMARY KEY,
  seen_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  detail   JSONB NOT NULL DEFAULT '{}'
);
