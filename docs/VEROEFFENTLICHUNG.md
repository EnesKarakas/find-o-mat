# Find-O-Mat veröffentlichen

Stand: Dezember 2026. Zuerst als Webseite, später als App in den Stores.

## Phase 1: Webseite live stellen

### Was du brauchst

| Punkt | Empfehlung |
|---|---|
| Domain | z. B. `find-o-mat.de`, bei einem deutschen Anbieter |
| Server | Ein kleiner Cloud-Server in der EU (z. B. Hetzner, netcup, IONOS) reicht für den Start. Mit Docker installiert. |
| Datenbank | Anfangs der Postgres-Container auf demselben Server. Bei Wachstum ein verwalteter Postgres in der EU. |
| HTTPS | Caddy als Reverse-Proxy (holt Zertifikate automatisch). Ohne HTTPS gibt es auf Handys keinen Standort und keine Kamera. |
| Backups | Täglich `pg_dump` der Datenbank und Sicherung des Fotoordners (oder Bucket-Versionierung). |
| Fotospeicher | Start: Ordner auf dem Server (Docker-Volume). Ab mehreren Servern: S3-kompatibler Bucket in der EU. |
| Admin-Zugang | `docker compose exec app node scripts/create-admin.js du@example.de` |

### Ablauf auf dem Server

```
git clone <dein-repo> find-o-mat && cd find-o-mat
cp .env.example .env        # NODE_ENV=production, TRUST_PROXY=1 setzen
docker compose --profile app up -d --build
docker compose exec app node scripts/create-admin.js du@example.de
```

Caddy davor (`/etc/caddy/Caddyfile`):

```
find-o-mat.de {
  reverse_proxy 127.0.0.1:3000
}
```

### Vor dem Start erledigen (wichtig in Deutschland)

1. **Impressum** (§ 5 DDG) und **Datenschutzerklärung** (DSGVO) als eigene Seiten, auf der Karte verlinkt.
   Die Datenschutzerklärung muss erklären: Fotos (Zweck Prüfung, nur Admin, Löschung bei Ablehnung), Standortabfrage,
   zufällige Geräte-ID, Server-Logs, und welche fremden Dienste Daten erhalten (siehe Punkt 2).
2. **Fremde Dienste reduzieren.** Die Seite lädt derzeit Schriften von Google Fonts und Leaflet von unpkg.com.
   Google Fonts direkt einzubinden, wurde in Deutschland schon abgemahnt (LG München, 2022).
   **Schriften und Leaflet vor dem Start selbst hosten.**
3. **Kartenkacheln:** `tile.openstreetmap.org` erlaubt nur geringe Nutzung (Tile Usage Policy). Für eine öffentliche Seite
   einen Kachel-Anbieter mit Vertrag nutzen (z. B. MapTiler, Stadia Maps, Thunderforest) oder Kacheln selbst hosten.
   Gleiches gilt für die Ortssuche über Nominatim (max. 1 Anfrage pro Sekunde) und die öffentlichen Overpass-Server.
4. **Nutzungsbedingungen** für Vorschläge: Wer ein Foto hochlädt, räumt dir das Recht ein, es zur Prüfung zu nutzen.
   Hinweis, keine Personen oder Kennzeichen zu fotografieren. Fotos mit erkennbaren Personen ablehnen.
5. **Aufbewahrung festlegen:** Fotos abgelehnter Vorschläge werden sofort gelöscht. Für freigegebene Vorschläge eine
   Frist festlegen (z. B. 90 Tage) und in der Datenschutzerklärung nennen. Ein Lösch-Job dafür fehlt noch.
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
