'use strict';
// OpenStreetMap-Automaten über Overpass, zwischengespeichert in Postgres (Tabelle osm_cells).
// Der Browser fragt Rasterzellen an; fehlende Zellen holt der Server gesammelt und teilt
// sie über die Datenbank mit allen Instanzen und Nutzern.
const config = require('./config');
const { query } = require('./db');

const CELL = config.osm.cellDeg;
let queue = Promise.resolve(); // Overpass-Anfragen pro Instanz nacheinander

function slimNode(n) {
  const t = n.tags || {};
  const tags = {};
  for (const k of Object.keys(t)) {
    if (['vending', 'name', 'brand', 'operator', 'description', 'note', 'opening_hours', 'indoor', 'level'].includes(k)
      || k.startsWith('payment:')) tags[k] = t[k];
  }
  return { id: n.id, lat: n.lat, lon: n.lon, tags };
}

async function fetchFromOverpass(cells) {
  const ys = cells.map(c => c[0]), xs = cells.map(c => c[1]);
  const bbox = [Math.min(...ys) * CELL, Math.min(...xs) * CELL, (Math.max(...ys) + 1) * CELL, (Math.max(...xs) + 1) * CELL]
    .map(n => n.toFixed(4)).join(',');
  const q = `[out:json][timeout:25];node["amenity"="vending_machine"](${bbox});out body;`;
  let lastErr;
  for (const url of config.osm.endpoints) {
    try {
      const r = await fetch(url, {
        method: 'POST',
        body: 'data=' + encodeURIComponent(q),
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'Find-O-Mat/0.2' },
        signal: AbortSignal.timeout(20000),
      });
      if (!r.ok) throw new Error('Overpass ' + r.status);
      const data = await r.json();
      const buckets = new Map(cells.map(([y, x]) => [`${y}:${x}`, []]));
      for (const n of data.elements || []) {
        const key = `${Math.floor(n.lat / CELL)}:${Math.floor(n.lon / CELL)}`;
        if (buckets.has(key)) buckets.get(key).push(slimNode(n));
      }
      const keys = [...buckets.keys()];
      await query(
        `INSERT INTO osm_cells (cell, fetched_at, nodes)
         SELECT k, now(), v FROM unnest($1::text[], $2::jsonb[]) AS t(k, v)
         ON CONFLICT (cell) DO UPDATE SET fetched_at = excluded.fetched_at, nodes = excluded.nodes`,
        [keys, keys.map(k => JSON.stringify(buckets.get(k)))],
      );
      return;
    } catch (e) { lastErr = e; }
  }
  throw lastErr;
}

async function freshCells(keys) {
  const r = await query(
    `SELECT cell, nodes FROM osm_cells WHERE cell = ANY($1) AND fetched_at > now() - make_interval(hours => $2)`,
    [keys, config.osm.ttlHours]);
  return new Map(r.rows.map(row => [row.cell, row.nodes]));
}

async function cellsFor(keys) {
  let have = await freshCells(keys);
  const missing = keys.filter(k => !have.has(k));
  if (missing.length) {
    const job = queue.then(async () => {
      // Eine andere Anfrage hat die Zellen evtl. inzwischen geladen
      const now = await freshCells(missing);
      const still = missing.filter(k => !now.has(k)).map(k => k.split(':').map(Number));
      if (still.length) await fetchFromOverpass(still);
    });
    queue = job.catch(() => {});
    try {
      await job;
    } catch (e) {
      // Lieber veraltete Daten als gar keine
      const stale = await query('SELECT cell, nodes FROM osm_cells WHERE cell = ANY($1)', [missing]);
      if (!stale.rows.length) throw e;
      for (const row of stale.rows) have.set(row.cell, row.nodes);
      return Object.fromEntries(keys.map(k => [k, have.get(k) || []]));
    }
    have = await freshCells(keys);
  }
  return Object.fromEntries(keys.map(k => [k, have.get(k) || []]));
}

module.exports = { cellsFor };
