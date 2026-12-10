'use strict';
const path = require('path');
const express = require('express');
const multer = require('multer');
const rateLimit = require('express-rate-limit');
const config = require('./config');
const { migrate } = require('./db');
const legal = require('./legal');
const tiles = require('./tiles');
const geocode = require('./geocode');
const osm = require('./osm');
const cleanup = require('./cleanup');

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', config.trustProxy);

// Sicherheits-Header. Kartenbilder dürfen nur vom eingestellten Anbieter kommen (TILE_PROVIDER).
const cspFor = t => [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self'",
  `img-src 'self' data: blob: ${t.origins.join(' ')}`.trim(),
  // Ortssuche und OpenStreetMap-Daten laufen über den eigenen Server
  "connect-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join('; ');
app.use((req, res, next) => {
  res.set({
    'Content-Security-Policy': cspFor(tiles.resolve()),
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Permissions-Policy': 'geolocation=(self), camera=(self)',
    'X-Frame-Options': 'DENY',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Resource-Policy': 'same-origin',
  });
  if (config.isProd) res.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  next();
});

app.use(express.json({ limit: '20kb' }));

// Grobe Obergrenze für alle API-Anfragen je IP (IPv6: je /56-Netz), schützt die Datenbank vor Fluten.
// Großzügig, weil sich im Mobilfunk viele Nutzer eine IP teilen.
app.use('/api', rateLimit({
  windowMs: 5 * 60 * 1000, limit: Number(process.env.LIMIT_API_PER_5MIN) || 1500,
  standardHeaders: 'draft-7', legacyHeaders: false,
  message: { error: 'Zu viele Anfragen. Bitte kurz warten.' },
}));

app.use('/api/admin', require('./routes/admin'));
app.use('/api', require('./routes/public'));
app.use('/api', (_req, res) => res.status(404).json({ error: 'Nicht gefunden.' }));

// Impressum und Datenschutz (Angaben aus LEGAL_* in .env)
legal.routes(app);

// Einstellungen für die Karte im Browser (Kartenanbieter aus TILE_* in .env)
app.get('/config.js', (_req, res) => {
  res.type('application/javascript').set('Cache-Control', config.isProd ? 'public, max-age=300' : 'no-store');
  res.send(`window.FOM_CONFIG = ${JSON.stringify({ tiles: tiles.clientConfig() })};\n`);
});

// Kartenbibliothek und Schriften vom eigenen Server (keine Daten an Google Fonts oder CDNs).
// Versionen stehen in package.json.
const VENDOR = {
  '/vendor/leaflet': 'node_modules/leaflet/dist',
  '/vendor/markercluster': 'node_modules/leaflet.markercluster/dist',
  '/vendor/fonts/inter': 'node_modules/@fontsource-variable/inter',
  '/vendor/fonts/archivo': 'node_modules/@fontsource-variable/archivo',
};
for (const [url, dir] of Object.entries(VENDOR)) {
  app.use(url, express.static(path.join(config.root, dir), { maxAge: config.isProd ? '7d' : 0, index: false }));
}

// Admin-Oberfläche (die Seite selbst ist nicht geheim; alle Daten brauchen eine Anmeldung)
app.use('/admin', (_req, res, next) => { res.set('X-Robots-Tag', 'noindex, nofollow'); next(); },
  express.static(path.join(config.root, 'admin'), { maxAge: config.isProd ? '1h' : 0 }));
app.use(express.static(path.join(config.root, 'public'), { maxAge: config.isProd ? '1h' : 0 }));

// Fehlerbehandlung
app.use((err, req, res, _next) => {
  if (err instanceof multer.MulterError) {
    const msg = err.code === 'LIMIT_FILE_SIZE' ? 'Das Foto ist zu groß (höchstens 12 MB).' : 'Ungültiger Upload.';
    return res.status(err.code === 'LIMIT_FILE_SIZE' ? 413 : 400).json({ error: msg });
  }
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Ungültige Anfrage.' });
  if (err.type === 'entity.too.large') return res.status(413).json({ error: 'Anfrage zu groß.' });
  // Andere Fehler durch die Anfrage selbst (z. B. kaputte URL-Kodierung): kein Serverfehler
  const status = err.status || err.statusCode;
  if (status >= 400 && status < 500) return res.status(status).json({ error: 'Ungültige Anfrage.' });
  console.error(`${req.method} ${req.path}:`, err);
  res.status(500).json({ error: 'Serverfehler. Bitte später erneut versuchen.' });
});

async function start() {
  // Falsch eingestellter Kartenanbieter: lieber gar nicht starten als eine leere Karte zeigen
  const tileErrors = tiles.resolve().errors;
  if (tileErrors.length) throw new Error('Kartenanbieter: ' + tileErrors.join(' '));
  const geoErrors = geocode.errors();
  if (geoErrors.length) throw new Error('Ortssuche: ' + geoErrors.join(' '));
  const osmErrors = osm.errors();
  if (osmErrors.length) throw new Error('OSM-Import: ' + osmErrors.join(' '));
  await migrate({ log: m => console.log(m) });
  const gaps = legal.missing();
  if (gaps.length) console.warn(`Impressum/Datenschutz unvollständig, bitte in .env setzen: ${gaps.join(', ')}`);
  cleanup.schedule();
  osm.schedule(); // OSM-Automaten wöchentlich importieren (OSM_IMPORT_DAYS)
  return new Promise(resolve => {
    const server = app.listen(config.port, '0.0.0.0', () => {
      console.log(`Find-O-Mat läuft auf http://localhost:${server.address().port}`);
      resolve(server);
    });
  });
}

if (require.main === module) {
  start().catch(e => { console.error('Start fehlgeschlagen:', e.message); process.exit(1); });
}

module.exports = { app, start };
