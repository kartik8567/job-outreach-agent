-- The angle of an email's second paragraph: 'gap' (an idea or question tied to his work) or 'software_angle'.
ALTER TABLE emails ADD COLUMN IF NOT EXISTS angle TEXT;
