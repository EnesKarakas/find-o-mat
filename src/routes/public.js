'use strict';
const crypto = require('crypto');
const express = require('express');
const multer = require('multer');
const sharp = require('sharp');
const rateLimit = require('express-rate-limit');
const config = require('../config');
const { query } = require('../db');
const storage = require('../storage');
const { thumbKey } = storage;
const osm = require('../osm');
const geocode = require('../geocode');
const { UUID, clean, machineFields } = require('../validate');

const router = express.Router();

const limiter = (max, windowMs, msg) => rateLimit({
  windowMs, limit: max, standardHeaders: 'draft-7', legacyHeaders: false,
  message: { error: msg },
});

const PUBLIC_COLS = `id, lat, lng, category, name, products, note, payment, indoor,
  created_at AS "createdAt", works, gone, last_confirmed AS "lastConfirmed"`;

// ---------- Öffentliche Automaten (nur freigegebene) ----------
router.get('/machines', async (req, res) => {
  const bbox = String(req.query.bbox || '').split(',').map(Number);
  if (bbox.length !== 4 || !bbox.every(Number.isFinite)) return res.status(400).json({ error: 'bbox=s,w,n,e fehlt.' });
  const [s, w, n, e] = bbox;
  // Vertauschte Ecken würden sonst die Größenprüfung umgehen und die ganze Welt abfragen
  if (s > n || w > e || s < -90 || n > 90 || w < -180 || e > 180) return res.status(400).json({ error: 'Ungültiger Kartenausschnitt.' });
  if (n - s > 2 || e - w > 3) return res.json([]); // zu großer Ausschnitt: Karte zeigt Zoom-Hinweis
  const r = await query(
    `SELECT ${PUBLIC_COLS} FROM machines
     WHERE status = 'approved' AND point(lng, lat) <@ box(point($1, $2), point($3, $4))
     LIMIT 5000`, [w, s, e, n]);
  res.set('Cache-Control', 'public, max-age=30');
  res.json(r.rows);
});

// ---------- Vorschlag mit Belegfoto ----------
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: config.photo.maxUploadBytes, files: 1, fields: 20, fieldSize: 2000 },
});

// Nur gängige Fotoformate dekodieren. SVG, TIFF, HEIF usw. werden gar nicht erst an die
// Bildbibliotheken gegeben (weniger Angriffsfläche bei künftigen Lücken in libvips & Co.).
const PHOTO_FORMATS = ['jpeg', 'png', 'webp'];
const PIXEL_LIMIT = 60_000_000;

// Bildverarbeitung braucht viel Speicher: höchstens 2 Fotos gleichzeitig, bis zu 20 warten.
function semaphore(max, queueMax) {
  let active = 0;
  const waiting = [];
  return async fn => {
    if (active >= max) {
      if (waiting.length >= queueMax) throw Object.assign(new Error('ausgelastet'), { busy: true });
      await new Promise(resolve => waiting.push(resolve));
    } else active++;
    try { return await fn(); } finally {
      const next = waiting.shift();
      if (next) next(); else active--;
    }
  };
}
const imageSlot = semaphore(2, 20);

async function processPhoto(buffer) {
  const meta = await sharp(buffer, { limitInputPixels: PIXEL_LIMIT }).metadata();
  if (!PHOTO_FORMATS.includes(meta.format)) throw new Error('Format nicht erlaubt: ' + meta.format);
  const img = sharp(buffer, { failOn: 'error', limitInputPixels: PIXEL_LIMIT }).rotate();
  const jpeg = await img.clone()
    .resize({ width: config.photo.maxEdge, height: config.photo.maxEdge, fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: config.photo.quality, mozjpeg: true })
    .toBuffer();
  const thumb = await img.clone().resize({ width: 240, height: 240, fit: 'cover' }).jpeg({ quality: 70 }).toBuffer();
  return { jpeg, thumb };
}

router.post('/submissions',
  limiter(config.limits.submissionsPerHour, 60 * 60 * 1000, 'Zu viele Vorschläge in kurzer Zeit. Bitte später erneut versuchen.'),
  upload.single('photo'),
  async (req, res) => {
    const { fields, error } = machineFields(req.body);
    if (error) return res.status(400).json({ error });
    if (!req.file) return res.status(400).json({ error: 'Bitte ein Foto des Automaten aufnehmen.' });
    const device = clean(req.body.device, 64) || null;

    if (device) {
      const c = await query(
        `SELECT count(*)::int AS n FROM machines WHERE submitter_id = $1 AND created_at > now() - interval '1 day'`, [device]);
      if (c.rows[0].n >= config.limits.submissionsPerDevicePerDay)
        return res.status(429).json({ error: 'Tageslimit für Vorschläge erreicht. Bitte morgen weitermachen.' });
    }

    // Bild prüfen und neu kodieren: entfernt EXIF/GPS-Metadaten, dreht nach Ausrichtung, verkleinert
    let jpeg, thumb;
    try {
      ({ jpeg, thumb } = await imageSlot(() => processPhoto(req.file.buffer)));
    } catch (e) {
      if (e.busy) return res.status(503).json({ error: 'Gerade sehr viel los. Bitte in einer Minute erneut senden.' });
      return res.status(400).json({ error: 'Das Foto konnte nicht gelesen werden. Bitte als JPG, PNG oder WebP senden.' });
    }

    const id = crypto.randomUUID();
    const d = new Date();
    const key = `photos/${d.getUTCFullYear()}/${String(d.getUTCMonth() + 1).padStart(2, '0')}/${id}.jpg`;
    await storage.put(key, jpeg, 'image/jpeg');
    await storage.put(thumbKey(key), thumb, 'image/jpeg');
    try {
      await query(
        `INSERT INTO machines (id, status, lat, lng, category, name, products, note, payment, indoor, photo_key, submitter_id)
         VALUES ($1, 'pending', $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [id, fields.lat, fields.lng, fields.category, fields.name, fields.products, fields.note, fields.payment, fields.indoor, key, device]);
    } catch (e) {
      await storage.remove(key).catch(() => {});
      await storage.remove(thumbKey(key)).catch(() => {});
      throw e;
    }
    res.status(202).json({ id, status: 'pending' });
  });

// Status eigener Vorschläge (die App merkt sich ihre IDs lokal)
router.get('/submissions/status', async (req, res) => {
  const ids = String(req.query.ids || '').split(',').filter(id => UUID.test(id)).slice(0, 50);
  if (!ids.length) return res.json([]);
  const r = await query(
    `SELECT id, status, category, name, created_at AS "createdAt", reviewed_at AS "reviewedAt"
     FROM machines WHERE id = ANY($1::uuid[])`, [ids]);
  res.set('Cache-Control', 'no-store');
  res.json(r.rows.map(m => ({ ...m, status: m.status === 'removed' ? 'approved' : m.status })));
});

// ---------- Bestätigen / als fehlend melden ----------
router.post('/machines/:id/vote',
  limiter(config.limits.votesPerHour, 60 * 60 * 1000, 'Zu viele Bewertungen. Bitte später erneut versuchen.'),
  async (req, res) => {
    const { id } = req.params;
    const vote = req.body?.vote;
    const voter = clean(req.body?.voter, 64);
    if (!UUID.test(id)) return res.status(404).json({ error: 'Automat nicht gefunden.' });
    if (!voter || !['works', 'gone'].includes(vote)) return res.status(400).json({ error: 'Ungültige Bewertung.' });
    const m = await query(`SELECT 1 FROM machines WHERE id = $1 AND status = 'approved'`, [id]);
    if (!m.rows[0]) return res.status(404).json({ error: 'Automat nicht gefunden.' });
    const ins = await query(
      `INSERT INTO votes (machine_id, voter, vote) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, [id, voter, vote]);
    if (!ins.rowCount) return res.status(409).json({ error: 'Du hast diesen Automaten schon bewertet.' });
    const r = await query(
      `UPDATE machines SET
         works = works + CASE WHEN $2 = 'works' THEN 1 ELSE 0 END,
         gone  = gone  + CASE WHEN $2 = 'gone'  THEN 1 ELSE 0 END,
         last_confirmed = CASE WHEN $2 = 'works' THEN now() ELSE last_confirmed END
       WHERE id = $1 RETURNING ${PUBLIC_COLS}`, [id, vote]);
    res.json(r.rows[0]);
  });

// ---------- OpenStreetMap-Daten (wöchentlich importiert, siehe src/osm.js) ----------
// Rasterzellen à 0,05°: gültig sind nur Zellen auf der Erde, und alle angefragten Zellen
// müssen nah beieinander liegen. Sonst ließe sich mit zwei weit entfernten Zellen eine
// Datenbankabfrage über die halbe Welt auslösen.
const CELL_MAX_Y = Math.round(90 / config.osm.cellDeg), CELL_MAX_X = Math.round(180 / config.osm.cellDeg);
const CELL_SPAN = 16;

router.get('/osm',
  limiter(60, 60 * 1000, 'Zu viele Kartenanfragen. Bitte kurz warten.'),
  async (req, res) => {
  const keys = [...new Set(String(req.query.cells || '').split(',').filter(k => /^-?\d{1,4}:-?\d{1,4}$/.test(k)))];
  if (!keys.length || keys.length > 40) return res.status(400).json({ error: 'Bitte näher heranzoomen.' });
  const cells = keys.map(k => k.split(':').map(Number));
  const ys = cells.map(c => c[0]), xs = cells.map(c => c[1]);
  const valid = cells.every(([y, x]) => y >= -CELL_MAX_Y && y < CELL_MAX_Y && x >= -CELL_MAX_X && x < CELL_MAX_X);
  if (!valid || Math.max(...ys) - Math.min(...ys) >= CELL_SPAN || Math.max(...xs) - Math.min(...xs) >= CELL_SPAN)
    return res.status(400).json({ error: 'Bitte näher heranzoomen.' });
  try {
    const data = await osm.cellsFor(keys);
    res.set('Cache-Control', 'public, max-age=3600');
    res.json(data);
  } catch (e) {
    console.warn('OSM-Automaten nicht lesbar:', e.message);
    res.status(503).json({ error: 'Automaten aus OpenStreetMap konnten nicht geladen werden.' });
  }
});

// ---------- Ortssuche (Weiterleitung an Nominatim, siehe src/geocode.js) ----------
// Nur auf Absenden, keine Vorschläge beim Tippen (das verbietet die Nominatim-Nutzungsrichtlinie).
router.get('/search',
  limiter(20, 60 * 1000, 'Zu viele Suchanfragen. Bitte kurz warten.'),
  async (req, res) => {
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  if (q.length < 2 || q.length > 200) return res.status(400).json({ error: 'Bitte 2 bis 200 Zeichen eingeben.' });
  try {
    const { results, cached } = await geocode.search(q);
    res.set('Cache-Control', 'private, max-age=3600');
    res.json({ results, cached });
  } catch (e) {
    if (!e.busy) console.warn('Ortssuche nicht erreichbar:', e.message);
    res.status(503).json({ error: e.busy ? 'Die Suche ist gerade ausgelastet. Bitte gleich nochmal.' : 'Suche gerade nicht möglich.' });
  }
});

router.get('/health', async (_req, res) => {
  await query('SELECT 1');
  res.json({ ok: true });
});

module.exports = router;
