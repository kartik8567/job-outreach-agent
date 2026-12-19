-- Replies from companies, stored in full, and the answer drafted for Kartik to review and send.
CREATE TABLE IF NOT EXISTS replies (
  id                BIGSERIAL PRIMARY KEY,
  company_id        BIGINT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  email_id          BIGINT REFERENCES emails(id) ON DELETE SET NULL,   -- our email they answered
  gmail_message_id  TEXT NOT NULL UNIQUE,
  gmail_thread_id   TEXT,
  rfc_message_id    TEXT,                                            -- their Message-ID header (for In-Reply-To)
  references_header TEXT,
  from_email        TEXT NOT NULL,
  from_name         TEXT,
  subject           TEXT,
  received_at       TIMESTAMPTZ NOT NULL,
  body              TEXT NOT NULL,                                   -- their new text, quotes and signature removed
  kind              TEXT CHECK (kind IN ('interested','not_now','question','task','rejection','auto_reply','stop')),
  classification    JSONB,
  state             TEXT NOT NULL DEFAULT 'new'
                    CHECK (state IN ('new','draft_ready','no_reply_needed','sent','answered_in_gmail','superseded','error')),
  state_reason      TEXT,
  draft_email_id    BIGINT REFERENCES emails(id) ON DELETE SET NULL,
  cost_usd          NUMERIC(10,5) NOT NULL DEFAULT 0,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS replies_company ON replies(company_id, received_at DESC);

-- A reply to them is an email row of kind 'reply' (same Send button, cap, spacing and pause).
ALTER TABLE emails DROP CONSTRAINT IF EXISTS emails_kind_check;
ALTER TABLE emails ADD CONSTRAINT emails_kind_check CHECK (kind IN ('initial','followup','reply'));
ALTER TABLE emails ADD COLUMN IF NOT EXISTS reply_id BIGINT REFERENCES replies(id) ON DELETE SET NULL;
-- Still one first email and one follow-up per company; replies can be many (one per message they send).
DROP INDEX IF EXISTS emails_one_per_kind;
CREATE UNIQUE INDEX emails_one_per_kind ON emails(company_id, kind) WHERE kind IN ('initial','followup');
CREATE UNIQUE INDEX IF NOT EXISTS emails_one_per_reply ON emails(reply_id) WHERE reply_id IS NOT NULL;
