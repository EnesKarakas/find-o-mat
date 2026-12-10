-- Find-O-Mat: Grundschema
-- Läuft auf jedem Postgres ab Version 13 (keine Erweiterungen nötig).

CREATE TABLE admins (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email         text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE admin_sessions (
  token_hash  text PRIMARY KEY,
  admin_id    uuid NOT NULL REFERENCES admins(id) ON DELETE CASCADE,
  expires_at  timestamptz NOT NULL
);
CREATE INDEX admin_sessions_expires ON admin_sessions (expires_at);

-- Ein Automat durchläuft: pending (Vorschlag) → approved (öffentlich) / rejected.
-- removed = war öffentlich, wurde vom Admin entfernt.
CREATE TABLE machines (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  status         text NOT NULL DEFAULT 'pending'
                 CHECK (status IN ('pending', 'approved', 'rejected', 'removed')),
  lat            double precision NOT NULL CHECK (lat BETWEEN -90 AND 90),
  lng            double precision NOT NULL CHECK (lng BETWEEN -180 AND 180),
  category       text NOT NULL,
  name           text NOT NULL DEFAULT '',
  products       text NOT NULL DEFAULT '',
  note           text NOT NULL DEFAULT '',
  payment        text[] NOT NULL DEFAULT '{}',
  indoor         boolean NOT NULL DEFAULT false,
  photo_key      text,          -- privater Speicherort des Belegfotos, nur für Admins
  submitter_id   text,          -- zufällige Geräte-ID aus der App, keine Personendaten
  created_at     timestamptz NOT NULL DEFAULT now(),
  reviewed_at    timestamptz,
  reviewed_by    uuid REFERENCES admins(id) ON DELETE SET NULL,
  review_note    text NOT NULL DEFAULT '',
  works          integer NOT NULL DEFAULT 0,
  gone           integer NOT NULL DEFAULT 0,
  last_confirmed timestamptz NOT NULL DEFAULT now()
);

-- Räumlicher Index nur über öffentliche Automaten: Kartenausschnitte bleiben auch bei
-- Millionen Einträgen schnell.
CREATE INDEX machines_approved_geo ON machines USING gist (point(lng, lat)) WHERE status = 'approved';
CREATE INDEX machines_pending ON machines (created_at) WHERE status = 'pending';
CREATE INDEX machines_reported ON machines (gone DESC) WHERE status = 'approved' AND gone > 0;
CREATE INDEX machines_submitter ON machines (submitter_id, created_at);

CREATE TABLE votes (
  machine_id uuid NOT NULL REFERENCES machines(id) ON DELETE CASCADE,
  voter      text NOT NULL,
  vote       text NOT NULL CHECK (vote IN ('works', 'gone')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (machine_id, voter)
);

-- Zwischenspeicher für OpenStreetMap-Daten, geteilt von allen Server-Instanzen.
CREATE TABLE osm_cells (
  cell       text PRIMARY KEY,          -- "y:x" in 0,05°-Raster
  fetched_at timestamptz NOT NULL,
  nodes      jsonb NOT NULL
);
