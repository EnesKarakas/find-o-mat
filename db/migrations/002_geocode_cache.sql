-- Zwischenspeicher für die Ortssuche. Gespeichert wird nur der (normalisierte) Suchbegriff
-- mit den Treffern, ohne Bezug zu der Person, die gesucht hat. Alte Einträge löscht src/cleanup.js.
CREATE TABLE geocode_cache (
  query      text PRIMARY KEY,
  results    jsonb NOT NULL,
  fetched_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX geocode_cache_fetched ON geocode_cache (fetched_at);
