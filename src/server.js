'use strict';
const path = require('path');
const express = require('express');
const multer = require('multer');
const config = require('./config');
const { migrate } = require('./db');

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', config.trustProxy);

// Sicherheits-Header
const CSP = [
  "default-src 'self'",
  "script-src 'self' https://unpkg.com",
  "style-src 'self' 'unsafe-inline' https://unpkg.com https://fonts.googleapis.com",
  "font-src https://fonts.gstatic.com",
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
