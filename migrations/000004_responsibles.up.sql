CREATE TABLE IF NOT EXISTS responsibles(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),code text UNIQUE NOT NULL,name text NOT NULL,phone text DEFAULT '',email text DEFAULT '',active boolean NOT NULL DEFAULT true,created_at timestamptz NOT NULL DEFAULT now());
ALTER TABLE equipment ADD COLUMN IF NOT EXISTS responsible_code text REFERENCES responsibles(code) ON UPDATE CASCADE;
CREATE INDEX IF NOT EXISTS idx_equipment_responsible_code ON equipment(responsible_code);
