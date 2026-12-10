-- Automaten aus OpenStreetMap werden regelmäßig komplett importiert (src/osm.js), statt sie bei
-- Nutzeranfragen einzeln bei Overpass abzufragen. Der bisherige Zwischenspeicher entfällt.
-- Die Daten bleiben getrennt von den Vorschlägen der Nutzer (Tabelle machines).
DROP TABLE IF EXISTS osm_cells;

CREATE TABLE osm_imports (
  id          bigserial PRIMARY KEY,
  areas       text NOT NULL,                 -- z. B. "DE" oder "DE,AT,CH"
  started_at  timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  ok          boolean,
  count       integer,
  error       text
);
-- Es läuft immer höchstens ein Import (auch bei mehreren Server-Instanzen)
CREATE UNIQUE INDEX osm_imports_one_running ON osm_imports ((true)) WHERE finished_at IS NULL;

CREATE TABLE osm_machines (
  osm_type  char(1) NOT NULL CHECK (osm_type IN ('n', 'w', 'r')),  -- node, way, relation
  osm_id    bigint NOT NULL,
  lat       double precision NOT NULL,
  lng       double precision NOT NULL,
  tags      jsonb NOT NULL,
  import_id bigint NOT NULL,                 -- letzter Import, der den Automaten gesehen hat
  PRIMARY KEY (osm_type, osm_id)
);
CREATE INDEX osm_machines_geo ON osm_machines USING gist (point(lng, lat));
CREATE INDEX osm_machines_import ON osm_machines (import_id);
