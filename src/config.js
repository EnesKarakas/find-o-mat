'use strict';
// Liest Einstellungen aus Umgebungsvariablen; eine .env-Datei im Projektordner wird
// automatisch geladen (bereits gesetzte Variablen haben Vorrang).
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');

(function loadDotEnv() {
  let text;
  try { text = fs.readFileSync(path.join(ROOT, '.env'), 'utf8'); } catch { return; }
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/i);
    if (!m || line.trim().startsWith('#')) continue;
    let v = m[2];
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    if (process.env[m[1]] === undefined) process.env[m[1]] = v;
  }
})();

const env = process.env;
const isProd = env.NODE_ENV === 'production';

const config = {
  root: ROOT,
  isProd,
  port: env.PORT !== undefined && env.PORT !== '' ? Number(env.PORT) : 3000,
  databaseUrl: env.DATABASE_URL || 'postgres://findomat:findomat@localhost:5432/findomat',
  databaseSsl: env.DATABASE_SSL === 'true',
  // Anzahl Proxies vor der App (z. B. 1 hinter nginx/Caddy/Load-Balancer), wichtig für Rate-Limits
  trustProxy: env.TRUST_PROXY ? Number(env.TRUST_PROXY) || env.TRUST_PROXY : false,
  storage: {
    driver: env.STORAGE_DRIVER || 'local',          // local | s3
    localDir: env.STORAGE_DIR || path.join(ROOT, 'storage'),
    s3: {
      bucket: env.S3_BUCKET,
      region: env.S3_REGION || 'eu-central-1',
      endpoint: env.S3_ENDPOINT || undefined,          // z. B. Cloudflare R2, Hetzner, MinIO
      accessKeyId: env.S3_ACCESS_KEY_ID,
      secretAccessKey: env.S3_SECRET_ACCESS_KEY,
      forcePathStyle: env.S3_FORCE_PATH_STYLE === 'true',
    },
  },
  photo: {
    maxUploadBytes: 12 * 1024 * 1024,
    maxEdge: 1600,
    quality: 80,
    // Fotos freigegebener Vorschläge werden so viele Tage nach der Freigabe gelöscht
    retentionDays: Number(env.PHOTO_RETENTION_DAYS) || 90,
  },
  session: {
    cookie: 'fom_admin',
    ttlHours: Number(env.ADMIN_SESSION_HOURS) || 12,
  },
  limits: {
    submissionsPerHour: Number(env.LIMIT_SUBMISSIONS_PER_HOUR) || 10,
    submissionsPerDevicePerDay: Number(env.LIMIT_SUBMISSIONS_PER_DEVICE_DAY) || 20,
    votesPerHour: 60,
    loginPer15Min: 10,
  },
  osm: {
    cellDeg: 0.05,
    ttlHours: 24,
    endpoints: (env.OVERPASS_URLS || 'https://overpass-api.de/api/interpreter,https://overpass.kumi.systems/api/interpreter,https://overpass.private.coffee/api/interpreter')
      .split(',').map(s => s.trim()).filter(Boolean),
  },
};

module.exports = config;
