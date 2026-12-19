-- Live progress of a pipeline run (steps, counts, the company being worked on), shown on Today while it runs.
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS progress JSONB;
