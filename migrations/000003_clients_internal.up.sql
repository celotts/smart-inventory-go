ALTER TABLE clients ADD COLUMN IF NOT EXISTS is_internal boolean NOT NULL DEFAULT false;
INSERT INTO clients(code,name,is_internal) VALUES('CLI-000','Depósito interno',true) ON CONFLICT(code) DO NOTHING;
