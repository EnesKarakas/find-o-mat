'use strict';
// Übernimmt Einträge aus der alten Version (data/machines.json) als freigegebene Automaten.
//   npm run import:json            → data/machines.json
//   npm run import:json -- datei.json
const fs = require('fs');
const path = require('path');
const { query, migrate, pool } = require('../src/db');
const { machineFields, UUID } = require('../src/validate');

(async () => {
  const file = path.resolve(process.argv[2] || path.join(__dirname, '..', 'data', 'machines.json'));
  const list = JSON.parse(fs.readFileSync(file, 'utf8'));
  await migrate({ log: () => {} });
  let added = 0, skipped = 0;
  for (const m of list) {
    const { fields, error } = machineFields(m);
    if (error || m.hidden) { skipped++; continue; }
    const r = await query(
      `INSERT INTO machines (id, status, lat, lng, category, name, products, note, payment, indoor,
                             created_at, reviewed_at, review_note, works, gone, last_confirmed)
       VALUES ($1, 'approved', $2, $3, $4, $5, $6, $7, $8, $9, $10, now(), 'Import aus Version 0.1', $11, $12, $13)
       ON CONFLICT (id) DO NOTHING`,
      [UUID.test(m.id) ? m.id : require('crypto').randomUUID(), fields.lat, fields.lng, fields.category, fields.name,
       fields.products, fields.note, fields.payment, fields.indoor, m.createdAt || new Date(),
       m.works | 0, m.gone | 0, m.lastConfirmed || m.createdAt || new Date()]);
    r.rowCount ? added++ : skipped++;
  }
  console.log(`${added} Automaten übernommen, ${skipped} übersprungen.`);
})()
  .catch(e => { console.error(e.message); process.exitCode = 1; })
  .finally(() => pool.end());
