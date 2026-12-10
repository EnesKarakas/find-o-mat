'use strict';
// Löscht Fotos freigegebener Vorschläge nach PHOTO_RETENTION_DAYS (Standard 90) – so wie in der
// Datenschutzerklärung angekündigt. Mehrere Server-Instanzen können das gleichzeitig ausführen:
// FOR UPDATE SKIP LOCKED sorgt dafür, dass jede Zeile nur einmal bearbeitet wird.
const config = require('./config');
const { query } = require('./db');
const storage = require('./storage');
const geocode = require('./geocode');

async function purgeOldPhotos({ batch = 200 } = {}) {
  let total = 0;
  for (;;) {
    const r = await query(
      `WITH old AS (
         SELECT id, photo_key FROM machines
         WHERE status = 'approved' AND photo_key IS NOT NULL
           AND reviewed_at < now() - make_interval(days => $1)
         ORDER BY reviewed_at
         LIMIT $2
         FOR UPDATE SKIP LOCKED
       )
       UPDATE machines m SET photo_key = NULL FROM old WHERE m.id = old.id
       RETURNING old.photo_key`, [config.photo.retentionDays, batch]);
    for (const { photo_key: key } of r.rows) {
      for (const k of [key, storage.thumbKey(key)]) {
        await storage.remove(k).catch(e => console.warn('Foto nicht gelöscht:', k, e.message));
      }
    }
    total += r.rowCount;
    if (r.rowCount < batch) break;
  }
  return total;
}

function schedule() {
  const run = () => Promise.all([
    purgeOldPhotos()
      .then(n => { if (n) console.log(`${n} Fotos nach Ablauf der Frist gelöscht.`); })
      .catch(e => console.warn('Foto-Bereinigung fehlgeschlagen:', e.message)),
    // Gespeicherte Suchbegriffe nach GEOCODER_CACHE_DAYS löschen (so in der Datenschutzerklärung angekündigt)
    geocode.purgeCache()
      .catch(e => console.warn('Such-Zwischenspeicher nicht bereinigt:', e.message)),
  ]);
  setTimeout(run, 60 * 1000).unref();
  setInterval(run, 6 * 60 * 60 * 1000).unref();
}

module.exports = { purgeOldPhotos, schedule };
