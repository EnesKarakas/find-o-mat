'use strict';
// Admin-Anmeldung: Passwörter mit scrypt, Sitzungen als zufälliges Token im HttpOnly-Cookie.
// In der Datenbank liegt nur der SHA-256-Hash des Tokens.
const crypto = require('crypto');
const { promisify } = require('util');
const config = require('./config');
const { query } = require('./db');

const scrypt = promisify(crypto.scrypt);
const SCRYPT = { N: 16384, r: 8, p: 1 };

async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(password, salt, 64, SCRYPT);
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64')}$${key.toString('base64')}`;
}

async function verifyPassword(password, stored) {
  const [alg, N, r, p, saltB64, keyB64] = String(stored).split('$');
  if (alg !== 'scrypt') return false;
  const expected = Buffer.from(keyB64, 'base64');
  const key = await scrypt(password, Buffer.from(saltB64, 'base64'), expected.length, { N: +N, r: +r, p: +p });
  return crypto.timingSafeEqual(key, expected);
}

const sha256 = s => crypto.createHash('sha256').update(s).digest('hex');

function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i <= 0) continue;
    // Kaputt kodierte Cookies ignorieren statt mit einem Serverfehler abzubrechen
    try { out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim()); } catch { /* ignorieren */ }
  }
  return out;
}

function cookieHeader(value, maxAgeSec) {
  return [
    `${config.session.cookie}=${encodeURIComponent(value)}`,
    'Path=/', 'HttpOnly', 'SameSite=Strict', `Max-Age=${maxAgeSec}`,
    config.isProd ? 'Secure' : null,
  ].filter(Boolean).join('; ');
}

// Verhindert Timing-Unterschiede zwischen "E-Mail unbekannt" und "Passwort falsch"
let dummyHash = null;

async function login(email, password) {
  const r = await query('SELECT id, email, password_hash FROM admins WHERE lower(email) = lower($1)', [email]);
  const admin = r.rows[0];
  if (!admin) {
    dummyHash ??= await hashPassword('dummy-password');
    await verifyPassword(password, dummyHash);
    return null;
  }
  if (!(await verifyPassword(password, admin.password_hash))) return null;
  const token = crypto.randomBytes(32).toString('base64url');
  await query(
    `INSERT INTO admin_sessions (token_hash, admin_id, expires_at) VALUES ($1, $2, now() + make_interval(hours => $3))`,
    [sha256(token), admin.id, config.session.ttlHours],
  );
  await query('DELETE FROM admin_sessions WHERE expires_at < now()');
  return { token, admin: { id: admin.id, email: admin.email } };
}

async function logout(token) {
  if (token) await query('DELETE FROM admin_sessions WHERE token_hash = $1', [sha256(token)]);
}

// Express-Middleware: setzt req.admin oder antwortet mit 401.
// Ändernde Anfragen brauchen zusätzlich den Header X-Requested-With (Schutz gegen CSRF,
// ergänzt SameSite=Strict).
async function requireAdmin(req, res, next) {
  try {
    const token = parseCookies(req.headers.cookie)[config.session.cookie];
    if (!token) return res.status(401).json({ error: 'Bitte anmelden.' });
    const r = await query(
      `SELECT a.id, a.email FROM admin_sessions s JOIN admins a ON a.id = s.admin_id
       WHERE s.token_hash = $1 AND s.expires_at > now()`, [sha256(token)]);
    if (!r.rows[0]) return res.status(401).json({ error: 'Sitzung abgelaufen. Bitte neu anmelden.' });
    if (!['GET', 'HEAD'].includes(req.method) && req.get('X-Requested-With') !== 'find-o-mat')
      return res.status(403).json({ error: 'Anfrage abgelehnt.' });
    req.admin = r.rows[0];
    next();
  } catch (e) { next(e); }
}

module.exports = { hashPassword, verifyPassword, login, logout, requireAdmin, parseCookies, cookieHeader };
