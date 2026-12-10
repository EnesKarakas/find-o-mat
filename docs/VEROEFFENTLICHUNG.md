# Find-O-Mat veröffentlichen

Stand: Dezember 2026. Zuerst als Webseite, später als App in den Stores.

## Phase 1: Webseite live stellen

### Was du brauchst

| Punkt | Empfehlung |
|---|---|
| Domain | z. B. `find-o-mat.de`, bei einem deutschen Anbieter |
| Server | Ein kleiner Cloud-Server in der EU mit Ubuntu 24.04 (z. B. Hetzner, netcup, IONOS). Der kleinste Tarif mit 2 GB RAM reicht für den Start. |
| Alles andere | steckt in `docker-compose.prod.yml` (siehe unten). |

`docker-compose.prod.yml` startet vier Container:

| Container | Aufgabe |
|---|---|
| `caddy` | HTTPS mit automatischem Let's-Encrypt-Zertifikat, leitet an die App weiter. Einzige offene Ports: 80 und 443. Keine Zugriffsprotokolle, IP-Adressen in Fehlermeldungen gekürzt. |
| `app` | Find-O-Mat (`NODE_ENV=production`, Secure-Cookies, HSTS). Nur intern erreichbar. |
| `db` | Postgres 16, nur intern erreichbar. Die App nutzt eine eigene Rolle ohne Superuser-Rechte; der Superuser `postgres` kann sich nur lokal im Container anmelden. |
| `backup` | Sichert täglich um 2 Uhr UTC Datenbank und Fotos nach `backups/` und löscht Sicherungen nach `BACKUP_KEEP_DAYS` (Standard 14) Tagen. |

Alle Container starten nach einem Absturz oder Server-Neustart von selbst. Logs sind pro Container auf 30 MB begrenzt.

### Server einrichten (einmalig)

1. Server bestellen (Ubuntu 24.04, mit deinem SSH-Schlüssel). Beim Domain-Anbieter einen **A-Eintrag** (und, falls
   vorhanden, einen AAAA-Eintrag) für die Domain auf die IP-Adresse des Servers setzen.
2. Per SSH anmelden, Docker installieren und die Firewall auf SSH und Web beschränken:
   ```
   curl -fsSL https://get.docker.com | sh
   ufw allow OpenSSH && ufw allow 80,443/tcp && ufw allow 443/udp && ufw enable
   ```
   Sobald die Anmeldung mit deinem SSH-Schlüssel klappt, Passwort-Anmeldungen abschalten
   (schützt vor automatisierten Passwort-Rateversuchen, die jeden Server im Internet treffen):
   ```
   printf 'PasswordAuthentication no\nKbdInteractiveAuthentication no\n' > /etc/ssh/sshd_config.d/00-find-o-mat.conf
   systemctl reload ssh
   ```
   Vorher in einem **zweiten** Terminal prüfen, dass die Anmeldung per Schlüssel funktioniert, sonst sperrst du dich aus.
3. Projekt holen und Einstellungen eintragen:
   ```
   git clone https://github.com/EnesKarakas/find-o-mat.git && cd find-o-mat
   cp .env.production.example .env
   openssl rand -hex 24        # Ausgabe als POSTGRES_PASSWORD eintragen
   nano .env                   # DOMAIN, POSTGRES_PASSWORD und LEGAL_* ausfüllen
   chmod 600 .env              # Passwort nur für root lesbar
   ```
4. Starten und dein Admin-Konto anlegen (fragt das Passwort verdeckt ab):
   ```
   docker compose -f docker-compose.prod.yml up -d --build
   docker compose -f docker-compose.prod.yml exec app node scripts/create-admin.js du@example.de
   ```
5. Prüfen: `https://deine-domain/api/health` meldet `ok`, der Prüfbereich liegt unter `https://deine-domain/admin/`.
   Klappt HTTPS nicht, zeigt `docker compose -f docker-compose.prod.yml logs caddy` den Grund (meist fehlt noch der DNS-Eintrag).

### Updates einspielen

```
cd find-o-mat && git pull
docker compose -f docker-compose.prod.yml pull --ignore-buildable
docker compose -f docker-compose.prod.yml build --pull
docker compose -f docker-compose.prod.yml up -d
```

Damit kommen auch Sicherheitsupdates für Caddy, Postgres und Node an. Am besten einmal im Monat ausführen,
außerdem Ubuntu aktuell halten (`apt update && apt upgrade`; Sicherheitsupdates installiert Ubuntu standardmäßig automatisch).
Datenbank-Änderungen laufen beim Start automatisch. Die Seite ist dabei nur wenige Sekunden weg.

### Sicherungen

- Liegen in `find-o-mat/backups/`: `db-<Datum>.dump` (Datenbank) und `photos-<Datum>.tar` (Fotos).
- Sie liegen auf demselben Server. Gegen einen Totalausfall zusätzlich beim Anbieter die automatische Server-Sicherung
  einschalten (bei Hetzner „Backups“ gegen Aufpreis) oder `backups/` regelmäßig auf einen anderen Speicher kopieren.
- Sofort sichern: `docker compose -f docker-compose.prod.yml exec backup sh /backup.sh now`
- Wiederherstellen (Datum einsetzen):
  ```
  docker compose -f docker-compose.prod.yml exec -T db pg_restore --clean --if-exists -U findomat -d findomat < backups/db-<Datum>.dump
  docker compose -f docker-compose.prod.yml exec -T app tar -xf - -C /app/storage < backups/photos-<Datum>.tar
  ```
- Mit `STORAGE_DRIVER=s3` liegen die Fotos im Bucket. Dort die Versionierung einschalten.

### Logs ansehen

```
docker compose -f docker-compose.prod.yml logs -f app
```

### Vor dem Start erledigen (wichtig in Deutschland)

1. **Impressum und Datenschutzerklärung:** Die Seiten gibt es unter `/impressum` und `/datenschutz`, verlinkt unten
   rechts auf der Karte und im Vorschlagsformular. Deine Angaben trägst du **auf dem Server** in `.env` ein
   (`LEGAL_NAME`, `LEGAL_STREET`, `LEGAL_CITY`, `LEGAL_EMAIL`, `LEGAL_HOSTER`, optional `LEGAL_PHONE`).
   So stehen sie nicht im öffentlichen Repo. Fehlt etwas, zeigt die Seite einen gelben Platzhalter und der Server warnt beim Start.
   Als Anschrift muss eine ladungsfähige Adresse stehen; wer die Privatadresse nicht zeigen möchte, kann einen
   Impressums-Service mit Geschäftsadresse nutzen.
   Die Texte sind eine sorgfältige Vorlage, aber keine Rechtsberatung. Vor dem Start einmal prüfen lassen
   (z. B. mit einem Generator wie dem der eRecht24 oder durch einen Anwalt).
2. ~~Fremde Dienste reduzieren~~ **Erledigt:** Schriften (Inter, Archivo) und Leaflet kommen vom eigenen Server
   (npm-Pakete, ausgeliefert unter `/vendor/…`). Der Browser lädt von außen nur noch die Kartenbilder; Ortssuche und OpenStreetMap-Automaten laufen über den eigenen Server (siehe Punkt 3).
3. **Kartenanbieter:** `tile.openstreetmap.org` erlaubt nur geringe Nutzung (Tile Usage Policy). Der Anbieter ist über
   `TILE_PROVIDER` in `.env` einstellbar; Datenschutzerklärung und Sicherheits-Header passen sich automatisch an.
   - **`maptiler`** (MapTiler AG, Schweiz): Konto unter https://cloud.maptiler.com, API-Schlüssel als `TILE_API_KEY`
     eintragen und im MapTiler-Konto **auf deine Domain beschränken** (der Schlüssel ist im Browser sichtbar, das ist
     bei Kartenkacheln normal). Der kostenlose Tarif ist nur für nicht-kommerzielle Nutzung und verlangt das
     MapTiler-Logo, das die Karte dann unten links zeigt. Bei kommerzieller Nutzung einen bezahlten Tarif wählen und
     `TILE_LOGO=false` setzen.
   - **`custom`**: jeder andere Anbieter oder ein eigener Kachel-Server über `TILE_URL`, `TILE_ATTRIBUTION` und die
     Angaben für die Datenschutzerklärung (`TILE_PROVIDER_NAME`, `TILE_PROVIDER_ADDRESS`, `TILE_PRIVACY_URL`, bei
     Anbietern außerhalb der EU `TILE_PROVIDER_TRANSFER`). Vorlage in `.env.example`.
   Ist der Anbieter falsch eingestellt (z. B. Schlüssel fehlt), startet der Server nicht und nennt den Grund.
   **Automaten aus OpenStreetMap:** Der Server lädt **einmal pro Woche nachts** den OpenStreetMap-Datenauszug der
   Gebiete aus `OSM_IMPORT_AREAS` von [Geofabrik](https://download.geofabrik.de) (Standard `DE`; auch `DE,AT,CH`
   oder Geofabrik-Namen wie `bayern`) und übernimmt alle Automaten in die Datenbank (`OSM_IMPORT_DAYS`, Standard 7).
   Die Datei wird schon beim Herunterladen gefiltert und nirgends gespeichert; der Server braucht dafür keinen
   zusätzlichen Speicherplatz. Für Deutschland sind das rund **4,6 GB Download pro Woche** (etwa 20 GB im Monat);
   prüfe, ob der Servertarif eingehenden Datenverkehr begrenzt. Mit einzelnen Bundesländern wird es weniger.
   Die Karte liest nur aus der Datenbank; Nutzer lösen nie eine Anfrage bei OpenStreetMap-Diensten aus.
   Die öffentlichen Overpass-Server sind dafür nicht geeignet: Sie sind für Menschen gedacht und sperren
   automatisierte Nutzer ([Regeln](https://dev.overpass-api.de/overpass-doc/en/preface/commons.html)).
   - Erster Import: startet zwei Minuten nach dem ersten Serverstart von selbst und dauert je nach Leitung einige
     Minuten. Bis dahin zeigt die Karte nur die eigenen Einträge.
   - Sofort importieren, z. B. nach Änderung der Gebiete:
     `docker compose -f docker-compose.prod.yml exec app node scripts/osm-import.js`
   - Kontrolle: `docker compose -f docker-compose.prod.yml logs app | grep OSM-Import`
   - Schlägt ein Import fehl (z. B. Download abgebrochen) oder kommen auffällig wenige Automaten zurück, bleibt der
     alte Stand erhalten; der nächste Versuch folgt frühestens nach 6 Stunden (nachts).
   - Außerhalb der eingestellten Gebiete zeigt die Karte nur die eigenen Einträge.
   **Ortssuche:** Der Browser fragt `/api/search`, der Server fragt Nominatim der OpenStreetMap Foundation
   ([Nutzungsrichtlinie](https://operations.osmfoundation.org/policies/nominatim/)). Die Richtlinie erlaubt höchstens
   1 Anfrage pro Sekunde **für die ganze Seite**, verlangt eine erkennbare Kennung (der Server schickt
   `Find-O-Mat/1.0 (https://DOMAIN)`), Zwischenspeichern, die Namensnennung von OpenStreetMap und verbietet
   Vorschläge beim Tippen. Das alles ist eingebaut: Suchen nur auf Absenden, Ergebnisse
   `GEOCODER_CACHE_DAYS` Tage gespeichert (Standard 7), gleichzeitige gleiche Suchen werden zusammengefasst, und mehr
   als 10 wartende Suchen werden mit „ausgelastet“ abgewiesen. Gilt nur, solange **eine** App-Instanz läuft; bei
   mehreren Instanzen oder vielen Nutzern einen anderen Dienst nehmen: `GEOCODER_URL` (Nominatim-kompatibel, z. B.
   ein bezahlter Anbieter oder ein eigener Nominatim-Server) und `GEOCODER_NAME` für die Datenschutzerklärung.
   Die OpenStreetMap Foundation kann den Zugang ohne Vorwarnung sperren; der Wechsel geht dann ohne neue App-Version.
4. **Nutzungsbedingungen** für Vorschläge: Wer ein Foto hochlädt, räumt dir das Recht ein, es zur Prüfung zu nutzen.
   Hinweis, keine Personen oder Kennzeichen zu fotografieren. Fotos mit erkennbaren Personen ablehnen.
5. **Aufbewahrung:** Fotos abgelehnter Vorschläge werden sofort gelöscht, Fotos freigegebener Vorschläge automatisch
   nach `PHOTO_RETENTION_DAYS` (Standard 90 Tage). Der Wert erscheint so auch in der Datenschutzerklärung.
6. **Auftragsverarbeitung (AVV)** mit Server-, Datenbank- und Speicheranbieter abschließen (bei EU-Anbietern meist ein Klick).

## Phase 2: App in den Stores (später)

Die Webseite wird mit **Capacitor** (aktuell Version 8) in eine Android- und iOS-App verpackt. Die App nutzt dieselbe
Server-API; dafür ist `window.FOM_API` in `public/app.js` vorbereitet.

### Konten und Kosten

| | Apple App Store | Google Play |
|---|---|---|
| Entwicklerkonto | Apple Developer Program, 99 USD pro Jahr | Google Play Console, 25 USD einmalig |
| Hardware | Mac mit Xcode zum Bauen (oder Cloud-Build-Dienst) | Android Studio (Windows geht) |
| Besonderheit | Prüfung jeder Version durch Apple | Neue **private** Konten: geschlossener Test mit mindestens **12 Testern über 14 Tage**, bevor die App öffentlich darf. Organisationskonten (mit D-U-N-S-Nummer) sind davon ausgenommen. |

### Hürden, die du kennen solltest

- **Apple 4.2 (Mindestfunktion):** Apps, die nur eine Webseite anzeigen, werden oft abgelehnt. Die App sollte echte
  App-Funktionen bieten: native Kamera, Standort, Offline-Karte der letzten Umgebung, ggf. Benachrichtigung bei Freigabe.
- **Apple 1.2 (Inhalte von Nutzern):** Filter vor Veröffentlichung (hast du durch die Admin-Prüfung), Möglichkeit zum
  Melden (vorhanden: „Nicht mehr da“; sinnvoll wäre noch „Unangemessen melden“) und eine Kontaktadresse.
- **Google Play und Tabak:** Google verbietet Apps, die den Verkauf von Tabak „ermöglichen“. Ob ein Automaten-Finder mit
  Zigaretten-Kategorie darunter fällt, ist nicht eindeutig geregelt. Risiko einplanen: Altersfreigabe 18 und notfalls
  die Kategorie in der Store-Version ausblenden.
- **Datenschutz-Angaben** in beiden Stores (Apple „App Privacy“, Google „Datensicherheit“): Fotos, ungefährer und genauer
  Standort, Geräte-ID.
- **Konten-Löschung:** Nur nötig, falls später Benutzerkonten eingeführt werden. Aktuell gibt es keine.

### Technische Schritte (wenn es so weit ist)

1. `npm install @capacitor/core @capacitor/cli @capacitor/android @capacitor/ios`
2. Build-Skript, das `public/` nach `www/` kopiert und `window.FOM_API = 'https://find-o-mat.de'` setzt.
3. Server: CORS für `capacitor://localhost` und `https://localhost` freigeben (nur öffentliche API, nicht `/api/admin`).
4. Berechtigungen eintragen: Kamera, Fotos, Standort (iOS `Info.plist`, Android `AndroidManifest.xml`).
5. App-Icons, Startbildschirm, Store-Screenshots, Datenschutz-URL.

## Quellen

- Google Play, Testanforderungen für neue private Konten: https://support.google.com/googleplay/android-developer/answer/14151465
- Google Play, Richtlinie zu eingeschränkten Inhalten (Tabak): https://support.google.com/googleplay/android-developer/answer/9878810
- Apple App Review Guidelines: https://developer.apple.com/app-store/review/guidelines/
- Capacitor Support-Policy: https://capacitorjs.com/docs/main/reference/support-policy
- OSM Tile Usage Policy: https://operations.osmfoundation.org/policies/tiles/
