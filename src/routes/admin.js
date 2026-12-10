'use strict';
const express = require('express');
const rateLimit = require('express-rate-limit');
const config = require('../config');
const { query, pool } = require('../db');
const storage = require('../storage');
const auth = require('../auth');
const { UUID, clean, machineFields } = require('../validate');

const router = express.Router();
router.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });

// ---------- Anmeldung ----------
router.post('/login',
  rateLimit({ windowMs: 15 * 60 * 1000, limit: config.limits.loginPer15Min, standardHeaders: 'draft-7', legacyHeaders: false,
    message: { error: 'Zu viele Anmeldeversuche. Bitte in 15 Minuten erneut versuchen.' } }),
  async (req, res) => {
    const email = clean(req.body?.email, 200);
    const password = String(req.body?.password ?? '');
    if (!email || !password) return res.status(400).json({ error: 'E-Mail und Passwort eingeben.' });
    const s = await auth.login(email, password);
    if (!s) return res.status(401).json({ error: 'E-Mail oder Passwort ist falsch.' });
    res.set('Set-Cookie', auth.cookieHeader(s.token, config.session.ttlHours * 3600));
    res.json(s.admin);
  });

router.post('/logout', async (req, res) => {
  await auth.logout(auth.parseCookies(req.headers.cookie)[config.session.cookie]);
  res.set('Set-Cookie', auth.cookieHeader('', 0));
  res.json({ ok: true });
});

router.use(auth.requireAdmin);

router.get('/me', (req, res) => res.json(req.admin));

// ---------- Übersicht ----------
const REPORTED = `status = 'approved' AND gone > 0`;

router.get('/stats', async (_req, res) => {
  const r = await query(`SELECT
      count(*) FILTER (WHERE status = 'pending')::int  AS pending,
      count(*) FILTER (WHERE ${REPORTED})::int          AS reported,
      count(*) FILTER (WHERE status = 'approved')::int AS approved,
      count(*) FILTER (WHERE status = 'rejected')::int AS rejected
    FROM machines`);
  res.json(r.rows[0]);
});

const ADMIN_COLS = `m.id, m.status, m.lat, m.lng, m.category, m.name, m.products, m.note, m.payment, m.indoor,
  m.photo_key IS NOT NULL AS "hasPhoto", m.submitter_id AS "submitterId", m.created_at AS "createdAt",
  m.reviewed_at AS "reviewedAt", a.email AS "reviewedBy", m.review_note AS "reviewNote",
  m.works, m.gone, m.last_confirmed AS "lastConfirmed"`;

const VIEWS = {
  pending:  { where: `m.status = 'pending'`, order: 'm.created_at ASC' },
  reported: { where: `m.status = 'approved' AND m.gone > 0`, order: 'm.gone DESC, m.created_at ASC' },
  approved: { where: `m.status = 'approved'`, order: 'm.reviewed_at DESC NULLS LAST' },
  rejected: { where: `m.status IN ('rejected', 'removed')`, order: 'm.reviewed_at DESC NULLS LAST' },
};

router.get('/machines', async (req, res) => {
  const v = VIEWS[req.query.view] || VIEWS.pending;
  const int = (v, def, min, max) => { const n = Math.trunc(Number(v)); return Number.isFinite(n) ? Math.min(Math.max(n, min), max) : def; };
  const limit = int(req.query.limit, 50, 1, 200);
  const offset = int(req.query.offset, 0, 0, 1_000_000);
  const r = await query(
    `SELECT ${ADMIN_COLS} FROM machines m LEFT JOIN admins a ON a.id = m.reviewed_by
     WHERE ${v.where} ORDER BY ${v.order} LIMIT $1 OFFSET $2`, [limit, offset]);
  res.json(r.rows);
});

async function loadMachine(id) {
  if (!UUID.test(id)) return null;
  const r = await query(
    `SELECT ${ADMIN_COLS}, m.photo_key FROM machines m LEFT JOIN admins a ON a.id = m.reviewed_by WHERE m.id = $1`, [id]);
  return r.rows[0] || null;
}

// Einzelner Eintrag mit möglichen Dubletten im Umkreis von ~60 m
router.get('/machines/:id', async (req, res) => {
  const m = await loadMachine(req.params.id);
  if (!m) return res.status(404).json({ error: 'Eintrag nicht gefunden.' });
  const dLat = 60 / 111320, dLng = 60 / (111320 * Math.cos(m.lat * Math.PI / 180));
  const near = await query(
    `SELECT id, status, lat, lng, category, name FROM machines
     WHERE id <> $1 AND status IN ('approved', 'pending')
       AND lat BETWEEN $2 AND $3 AND lng BETWEEN $4 AND $5
     LIMIT 20`, [m.id, m.lat - dLat, m.lat + dLat, m.lng - dLng, m.lng + dLng]);
  const sameDevice = m.submitterId ? (await query(
    `SELECT count(*)::int AS total,
            count(*) FILTER (WHERE status = 'rejected')::int AS rejected,
            count(*) FILTER (WHERE status = 'approved')::int AS approved
     FROM machines WHERE submitter_id = $1`, [m.submitterId])).rows[0] : null;
  delete m.photo_key;
  res.json({ ...m, nearby: near.rows, submitter: sameDevice });
});

// Belegfoto – ausschließlich für angemeldete Admins
router.get('/machines/:id/photo', async (req, res) => {
  const m = await loadMachine(req.params.id);
  if (!m?.photo_key) return res.status(404).json({ error: 'Kein Foto vorhanden.' });
  const buf = (req.query.size === 'thumb' && await storage.get(storage.thumbKey(m.photo_key))) || await storage.get(m.photo_key);
  if (!buf) return res.status(404).json({ error: 'Foto nicht gefunden.' });
  res.set({ 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, no-store', 'Content-Disposition': 'inline' });
  res.send(buf);
});

// ---------- Entscheidungen ----------
// action: approve | reject | remove | restore | save | reset_reports
router.patch('/machines/:id', async (req, res) => {
  const m = await loadMachine(req.params.id);
  if (!m) return res.status(404).json({ error: 'Eintrag nicht gefunden.' });
  const action = req.body?.action;
  const note = clean(req.body?.note, 300);
  const { fields, error } = machineFields(req.body?.fields || {}, { partial: true });
  if (error) return res.status(400).json({ error });

  const allowed = {
    approve: ['pending', 'rejected', 'removed'],
    reject: ['pending'],
    remove: ['approved'],
    restore: ['rejected', 'removed'],
    save: ['pending', 'approved'],
    reset_reports: ['approved'],
  };
  if (!allowed[action]) return res.status(400).json({ error: 'Unbekannte Aktion.' });
  if (!allowed[action].includes(m.status)) return res.status(409).json({ error: 'Der Eintrag wurde inzwischen geändert. Bitte neu laden.' });

  const client = await pool.connect();
  let deletePhoto = null;
  try {
    await client.query('BEGIN');
    const sets = [];
    const vals = [m.id];
    const set = (col, v) => { vals.push(v); sets.push(`${col} = $${vals.length}`); };
    for (const [k, v] of Object.entries(fields)) set(k, v);

    if (action === 'approve' || action === 'restore') {
      if (action === 'restore' && m.status === 'rejected') set('status', 'pending');
      else set('status', 'approved');
      if (action === 'approve') { sets.push('reviewed_at = now()'); set('reviewed_by', req.admin.id); set('review_note', note); }
    } else if (action === 'reject' || action === 'remove') {
      set('status', action === 'reject' ? 'rejected' : 'removed');
      sets.push('reviewed_at = now()'); set('reviewed_by', req.admin.id); set('review_note', note);
      // Datensparsamkeit: Foto und Bewertungen abgelehnter/entfernter Einträge werden gelöscht
      if (m.photo_key) { deletePhoto = m.photo_key; sets.push('photo_key = NULL'); }
      await client.query('DELETE FROM votes WHERE machine_id = $1', [m.id]);
      sets.push('works = 0', 'gone = 0');
    } else if (action === 'reset_reports') {
      sets.push('gone = 0', 'last_confirmed = now()');
      await client.query(`DELETE FROM votes WHERE machine_id = $1 AND vote = 'gone'`, [m.id]);
    }
    if (sets.length) {
      // Nur ändern, wenn der Status noch derselbe ist (zwei Admins gleichzeitig, doppelter Klick)
      vals.push(m.status);
      const u = await client.query(`UPDATE machines SET ${sets.join(', ')} WHERE id = $1 AND status = $${vals.length}`, vals);
      if (!u.rowCount) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'Der Eintrag wurde inzwischen geändert. Bitte neu laden.' });
      }
    }
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
  if (deletePhoto) {
    for (const k of [deletePhoto, storage.thumbKey(deletePhoto)])
      await storage.remove(k).catch(e => console.warn('Foto nicht gelöscht:', e.message));
  }
  const updated = await loadMachine(m.id);
  delete updated.photo_key;
  res.json(updated);
});

module.exports = router;
