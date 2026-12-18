-- ICP + credibility score (0-100) per company, its five parts and reasons, and the owner's override.
-- icp_override = true: Kartik un-skipped a company the ICP check had skipped, so the gate lets it through.
ALTER TABLE companies ADD COLUMN IF NOT EXISTS icp JSONB;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS icp_score INT;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS icp_checked_at TIMESTAMPTZ;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS icp_override BOOLEAN NOT NULL DEFAULT false;
