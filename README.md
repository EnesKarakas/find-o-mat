# Find-O-Mat

Mobile Webseite, die Automaten (Snacks, Getränke, Kaffee, Zigaretten, Regiomaten, Fahrkarten, Kondome …) auf einer Karte zeigt.
Besucher schlagen neue Automaten **mit Foto** vor. Ein Admin prüft jeden Vorschlag; erst nach der Freigabe erscheint er öffentlich.
Die Fotos sieht nur das Prüfteam.

## Lokal starten

Voraussetzungen: Node 20+, Docker Desktop.

```
npm install
docker compose up -d db          # Postgres starten
copy .env.example .env           # Einstellungen (einmalig)
npm run admin:create -- du@example.de
npm run dev
```

- Karte: http://localhost:3000
- Prüfbereich: http://localhost:3000/admin/

Daten der alten Version (`data/machines.json`) übernimmt `npm run import:json` als freigegebene Automaten.

## Ablauf

1. Besucher tippt **Automat vorschlagen**, setzt die Nadel, wählt die Kategorie und **macht ein Foto** (Pflicht).
2. Der Server prüft das Bild, verkleinert es, entfernt alle Metadaten (GPS, Kamera) und legt es **privat** ab.
   Der Eintrag bekommt den Status `pending` und ist öffentlich unsichtbar.
3. Im Prüfbereich sieht der Admin Foto, Karte (mit Einträgen im Umkreis von 60 m als Dubletten-Hinweis) und
   kann Angaben korrigieren. **Freigeben** → öffentlich. **Ablehnen** (mit Grund) → Foto wird sofort gelöscht.
4. Besucher sehen unter **Meine Vorschläge** den Stand (In Prüfung / Freigegeben / Nicht übernommen).
5. Meldungen „Nicht mehr da“ landen im Reiter **Gemeldet**; der Admin entfernt den Automaten oder setzt die Meldungen zurück.

## Aufbau

| Pfad | Zweck |
|---|---|
| `src/server.js` | Express-Server, Sicherheits-Header, statische Dateien |
| `src/routes/public.js` | Karte, Vorschläge mit Foto, Status, Bewertungen, OSM-Daten |
| `src/routes/admin.js` | Anmeldung, Warteschlange, Foto-Abruf, Entscheidungen |
| `src/auth.js` | Admin-Passwörter (scrypt) und Sitzungen (HttpOnly-Cookie) |
| `src/storage.js` | Fotospeicher: lokaler Ordner oder S3-kompatibler Bucket |
| `src/osm.js`, `src/pbf.js` | OpenStreetMap-Automaten: wöchentlicher Import aus dem Geofabrik-Datenauszug (`OSM_IMPORT_AREAS`), Karte liest nur aus Postgres. Sofort: `npm run osm-import` |
| `src/legal.js`, `legal/` | Impressum und Datenschutz; persönliche Angaben kommen aus `LEGAL_*` in `.env` |
| `src/tiles.js` | Kartenanbieter (`TILE_PROVIDER`: osm, maptiler, custom), liefert `/config.js` und die erlaubten Bildquellen |
| `src/geocode.js` | Ortssuche über den eigenen Server (`/api/search`): Zwischenspeicher, max. 1 Anfrage/Sekunde an Nominatim |
| `src/cleanup.js` | Löscht Fotos freigegebener Vorschläge nach `PHOTO_RETENTION_DAYS` |
| `db/migrations/` | Datenbankschema; wird beim Start automatisch angewendet |
| `public/` | Webseite für Besucher |
| `admin/` | Prüfbereich |
| `test/` | Ende-zu-Ende-Test des Freigabe-Ablaufs (`npm test`) |

## Skalierung

- **Datenbank:** Postgres mit räumlichem Index (GiST) nur über freigegebene Automaten. Kartenausschnitte bleiben auch bei
  Millionen Einträgen schnell. Funktioniert mit jedem verwalteten Postgres (Neon, Supabase, Hetzner, AWS RDS …).
- **Server:** zustandslos. Mehrere Instanzen hinter einem Load-Balancer sind möglich, sobald `STORAGE_DRIVER=s3` gesetzt ist
  (sonst liegen Fotos nur auf einem Server). Migrationen sind gegen gleichzeitigen Start abgesichert.
- **OSM-Daten:** in der Datenbank zwischengespeichert, geteilt von allen Instanzen, 24 h gültig.
- **Noch pro Instanz:** Rate-Limits liegen im Arbeitsspeicher. Bei mehreren Instanzen einen gemeinsamen Speicher
  (z. B. Redis) für `express-rate-limit` einbinden.

## Tests

```
docker compose up -d db
npm test
```

Der Test legt eine eigene Datenbank `findomat_test` an und prüft: Foto ist Pflicht, offene Vorschläge sind unsichtbar,
Fotos nur mit Anmeldung, Metadaten werden entfernt, Freigabe macht öffentlich, Ablehnen löscht das Foto, CSRF-Schutz, Abmelden.

## Veröffentlichen

Für den Server gibt es `docker-compose.prod.yml`: Caddy mit automatischem HTTPS, App, Postgres (nicht von außen erreichbar)
und eine tägliche Sicherung nach `backups/`. Einstellungen kommen aus `.env` (Vorlage: `.env.production.example`).

```
docker compose -f docker-compose.prod.yml up -d --build
```

Schritt für Schritt, inklusive rechtlicher Punkte: [docs/VEROEFFENTLICHUNG.md](docs/VEROEFFENTLICHUNG.md).
