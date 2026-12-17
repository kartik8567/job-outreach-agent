-- Two outreach tracks: 'job' (a matching job post exists) and 'funded' (the startup raised money recently;
-- the email asks to join the team without claiming a posting exists). Funding facts come from a news article.
ALTER TABLE companies ADD COLUMN IF NOT EXISTS track TEXT NOT NULL DEFAULT 'job' CHECK (track IN ('job', 'funded'));
-- { round, amount, date (YYYY-MM-DD), investors, url (article), title (headline), source (feed name) }
ALTER TABLE companies ADD COLUMN IF NOT EXISTS funding JSONB;
CREATE INDEX IF NOT EXISTS companies_track_idx ON companies(track, stage);
-- Ranking (code only): total score and the parts it came from, shown under "Why this company".
ALTER TABLE companies ADD COLUMN IF NOT EXISTS score INT NOT NULL DEFAULT 0;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS score_breakdown JSONB;
-- Job-alert emails already parsed (Gmail message ids), so each is read once. Gmail itself is never modified.
CREATE TABLE IF NOT EXISTS alert_messages (
  message_id  TEXT PRIMARY KEY,
  platform    TEXT,
  jobs        INT NOT NULL DEFAULT 0,
  method      TEXT NOT NULL DEFAULT 'code' CHECK (method IN ('code', 'llm', 'none', 'skipped')),
  processed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
