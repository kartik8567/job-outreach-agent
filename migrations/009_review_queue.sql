-- An email rewritten in the app after a Gmail draft was made from it: the old draft stays in Gmail (the app never
-- edits or deletes it) and is shown as out of date.
ALTER TABLE emails ADD COLUMN IF NOT EXISTS stale_gmail_draft JSONB;

-- "Save & next" in the review queue: Kartik read the email and it is ready to send when he chooses.
ALTER TABLE emails ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMPTZ;
