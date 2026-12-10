'use strict';
const path = require('path');
const express = require('express');
const multer = require('multer');
const config = require('./config');
const { migrate } = require('./db');
const legal = require('./legal');
const cleanup = require('./cleanup');

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', config.trustProxy);

// Sicherheits-Header
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self'",
  "img-src 'self' data: blob: https://tile.openstreetmap.org",
  "connect-src 'self' https://nominatim.openstreetmap.org",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join('; ');
app.use((req, res, next) => {
  res.set({
    'Content-Security-Policy': CSP,
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Permissions-Policy': 'geolocation=(self), camera=(self)',
  });
  if (config.isProd) res.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  next();
});

app.use(express.json({ limit: '20kb' }));

app.use('/api/admin', require('./routes/admin'));
app.use('/api', require('./routes/public'));
app.use('/api', (_req, res) => res.status(404).json({ error: 'Nicht gefunden.' }));

// Impressum und Datenschutz (Angaben aus LEGAL_* in .env)
legal.routes(app);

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
  console.error(`${req.method} ${req.path}:`, err);
  res.status(500).json({ error: 'Serverfehler. Bitte später erneut versuchen.' });
});

async function start() {
  await migrate({ log: m => console.log(m) });
  const gaps = legal.missing();
  if (gaps.length) console.warn(`Impressum/Datenschutz unvollständig, bitte in .env setzen: ${gaps.join(', ')}`);
  cleanup.schedule();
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
