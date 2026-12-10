'use strict';
// Importiert die Automaten aus OpenStreetMap sofort, unabhängig vom Wochenrhythmus.
//   npm run osm-import
//   Server: docker compose -f docker-compose.prod.yml exec app node scripts/osm-import.js
// Die Gebiete kommen aus .env (OSM_IMPORT_AREAS), siehe src/osm.js.
const { migrate, pool } = require('../src/db');
const osm = require('../src/osm');

(async () => {
  const bad = osm.errors();
  if (bad.length) throw new Error(bad.join(' '));
  await migrate({ log: () => {} });
  console.log(`Importiere Automaten für ${osm.settings().areas.join(', ')} … (dauert einige Minuten)`);
  const r = await osm.runImport();
  if (r.skipped) console.log('Es läuft bereits ein Import. Nichts zu tun.');
})()
  .catch(e => { console.error('Import fehlgeschlagen:', e.message); process.exitCode = 1; })
  .finally(() => pool.end());
