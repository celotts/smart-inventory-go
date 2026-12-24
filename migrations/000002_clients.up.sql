CREATE TABLE IF NOT EXISTS clients(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),code text UNIQUE NOT NULL,name text NOT NULL,phone text DEFAULT '',email text DEFAULT '',active boolean NOT NULL DEFAULT true,created_at timestamptz NOT NULL DEFAULT now());
ALTER TABLE equipment ADD COLUMN IF NOT EXISTS client_code text REFERENCES clients(code) ON UPDATE CASCADE;
CREATE INDEX IF NOT EXISTS idx_equipment_client_code ON equipment(client_code);
INSERT INTO clients(code,name) VALUES('CLI-001','Cliente demo'),('CLI-002','Acme Corporativo') ON CONFLICT(code) DO NOTHING;
