-- The project an email leads with (chosen in code before writing), so consecutive emails vary their example.
ALTER TABLE emails ADD COLUMN IF NOT EXISTS proof_key TEXT;
ALTER TABLE emails ADD COLUMN IF NOT EXISTS proof JSONB;
