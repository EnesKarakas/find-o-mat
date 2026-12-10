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
      const img = sharp(req.file.buffer, { failOn: 'error', limitInputPixels: 60_000_000 }).rotate();
      jpeg = await img.clone()
        .resize({ width: config.photo.maxEdge, height: config.photo.maxEdge, fit: 'inside', withoutEnlargement: true })
        .jpeg({ quality: config.photo.quality, mozjpeg: true })
        .toBuffer();
      thumb = await img.clone().resize({ width: 240, height: 240, fit: 'cover' }).jpeg({ quality: 70 }).toBuffer();
    } catch {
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

// ---------- OpenStreetMap-Daten ----------
router.get('/osm', async (req, res) => {
  const keys = [...new Set(String(req.query.cells || '').split(',').filter(k => /^-?\d{1,4}:-?\d{1,4}$/.test(k)))];
  if (!keys.length || keys.length > 40) return res.status(400).json({ error: 'Bitte näher heranzoomen.' });
  try {
    const data = await osm.cellsFor(keys);
    res.set('Cache-Control', 'public, max-age=600');
    res.json(data);
  } catch (e) {
    console.warn('Overpass nicht erreichbar:', e.message);
    res.status(503).json({ error: 'OpenStreetMap ist gerade nicht erreichbar.' });
  }
});

router.get('/health', async (_req, res) => {
  await query('SELECT 1');
  res.json({ ok: true });
});

module.exports = router;
