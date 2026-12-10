'use strict';
// Automaten aus OpenStreetMap. Der Server lädt einmal pro Woche (nachts) den OpenStreetMap-Datenauszug der
// eingestellten Gebiete von Geofabrik (https://download.geofabrik.de, für automatische Downloads gedacht),
// filtert noch während des Downloads alle Automaten heraus (amenity=vending_machine, src/pbf.js) und
// speichert sie in osm_machines. Die Karte liest nur aus der Datenbank; Nutzer lösen keine Anfragen bei
// OpenStreetMap-Diensten aus. Die öffentlichen Overpass-Server eignen sich dafür nicht: Sie sind für
// Menschen gedacht und sperren automatisierte Nutzer.
//
// OSM_IMPORT_AREAS      Gebiete, kommagetrennt: Ländercodes (DE, AT, CH …) oder Geofabrik-Namen
//                       (z. B. bayern, baden-wuerttemberg). Standard: DE
// OSM_IMPORT_DAYS       Tage zwischen zwei Importen (Standard: 7 im Livebetrieb, 0 = aus in der Entwicklung,
//                       damit nicht der eigene Internetanschluss mit Downloads belastet wird)
// OSM_IMPORT_INDEX_URL  Verzeichnis der Datenauszüge (Standard: Geofabrik), z. B. für einen Spiegelserver
//
// Sofort importieren: npm run osm-import (Server: … exec app node scripts/osm-import.js)
const config = require('./config');
const { query } = require('./db');
const pbf = require('./pbf');

const DEFAULT_INDEX = 'https://download.geofabrik.de/index-v1-nogeom.json';
const NIGHT = [1, 5];        // automatischer Import nur zwischen 1 und 5 Uhr (UTC)
const RETRY_AFTER_H = 6;     // nach einem Fehlschlag frühestens so viele Stunden später erneut

const env = () => process.env;
function settings() {
  const days = env().OSM_IMPORT_DAYS;
  return {
    areas: (env().OSM_IMPORT_AREAS || 'DE').split(',').map(s => s.trim()).filter(Boolean),
    days: days === undefined || days === '' ? (config.isProd ? 7 : 0) : Math.max(0, Number(days) || 0),
    indexUrl: env().OSM_IMPORT_INDEX_URL || DEFAULT_INDEX,
  };
}

function errors() {
  const bad = settings().areas.filter(a => !/^([A-Za-z]{2}|[a-z0-9][a-z0-9/_-]*)$/.test(a));
  return bad.length ? [`OSM_IMPORT_AREAS enthält ungültige Gebiete: ${bad.join(', ')} (Beispiele: DE, AT, bayern).`] : [];
}

function userAgent() {
  const domain = env().DOMAIN;
  return `Find-O-Mat/1.0 (${domain ? 'https://' + domain : 'selbst gehostet'})`;
}

// Gebiet → Download-Adresse aus dem Geofabrik-Verzeichnis
async function regions() {
  const r = await fetch(settings().indexUrl, { headers: { 'User-Agent': userAgent() }, signal: AbortSignal.timeout(60000) });
  if (!r.ok) throw new Error(`Geofabrik-Verzeichnis nicht erreichbar (${r.status}).`);
  const data = await r.json();
  return (data.features || []).map(f => f.properties || {});
}
function pbfUrl(area, list) {
  const iso = /^[A-Za-z]{2}$/.test(area) ? area.toUpperCase() : null;
  const hit = list.find(p => p.id === area) || (iso && list.find(p => (p['iso3166-1:alpha2'] || []).includes(iso)));
  if (!hit?.urls?.pbf) throw new Error(`Gebiet ${area} bei Geofabrik nicht gefunden. Ländercode (z. B. DE) oder Geofabrik-Name (z. B. bayern) angeben.`);
  return hit.urls.pbf;
}

const KEEP = ['vending', 'name', 'brand', 'operator', 'description', 'note', 'opening_hours', 'indoor', 'level'];
function slim(n) {
  const tags = {};
  for (const [k, v] of Object.entries(n.tags || {})) if (KEEP.includes(k) || k.startsWith('payment:')) tags[k] = String(v).slice(0, 500);
  return { type: 'n', id: n.id, lat: n.lat, lng: n.lng, tags };
}

// Ein Gebiet herunterladen und dabei filtern; gespeichert wird in Paketen, der Download wartet solange
async function importArea(area, url, run) {
  const res = await fetch(url, { headers: { 'User-Agent': userAgent() }, signal: AbortSignal.timeout(3 * 3600 * 1000) });
  if (!res.ok || !res.body) throw new Error(`Download für ${area} fehlgeschlagen (${res.status}).`);
  let batch = [], found = 0;
  for await (const n of pbf.nodesWithTag(res.body, 'amenity', 'vending_machine')) {
    if (!Number.isFinite(n.lat) || !Number.isFinite(n.lng)) continue;
    batch.push(slim(n));
    if (batch.length >= 1000) { await save(batch, run); found += batch.length; batch = []; }
  }
  await save(batch, run);
  return found + batch.length;
}

async function save(items, run) {
  for (let i = 0; i < items.length; i += 1000) {
    const part = items.slice(i, i + 1000);
    await query(
      `INSERT INTO osm_machines (osm_type, osm_id, lat, lng, tags, import_id)
       SELECT t, i, la, lo, tg, $6 FROM unnest($1::char[], $2::bigint[], $3::float8[], $4::float8[], $5::jsonb[]) AS u(t, i, la, lo, tg)
       ON CONFLICT (osm_type, osm_id) DO UPDATE
         SET lat = excluded.lat, lng = excluded.lng, tags = excluded.tags, import_id = excluded.import_id`,
      [part.map(m => m.type), part.map(m => m.id), part.map(m => m.lat), part.map(m => m.lng),
        part.map(m => JSON.stringify(m.tags)), run]);
  }
}

// Kompletter Import aller Gebiete. Gelöscht wird erst, wenn alle Gebiete geklappt haben –
// bei einem Fehler bleibt der bisherige Stand vollständig erhalten.
async function runImport({ log = console.log } = {}) {
  const { areas } = settings();
  const areasKey = areas.join(',');
  // Hängengebliebene Läufe (z. B. Neustart mitten im Import) freigeben
  await query(`UPDATE osm_imports SET finished_at = now(), ok = false, error = 'abgebrochen'
               WHERE finished_at IS NULL AND started_at < now() - interval '6 hours'`);
  let run;
  try {
    run = (await query('INSERT INTO osm_imports (areas) VALUES ($1) RETURNING id', [areasKey])).rows[0].id;
  } catch (e) {
    if (e.code === '23505') return { skipped: true };
    throw e;
  }
  try {
    const list = await regions();
    const urls = areas.map(a => [a, pbfUrl(a, list)]); // alle Gebiete prüfen, bevor etwas geladen wird
    for (const [area, url] of urls) {
      const t0 = Date.now();
      const found = await importArea(area, url, run);
      if (!found) throw new Error(`Keine Automaten in ${area} gefunden.`);
      log(`OSM-Import ${area}: ${found} Automaten in ${Math.round((Date.now() - t0) / 1000)} s`);
    }

    const seen = (await query('SELECT count(*)::int AS n FROM osm_machines WHERE import_id = $1', [run])).rows[0].n;
    // Plausibilität: Bricht die Zahl gegenüber dem letzten Import desselben Gebiets stark ein,
    // ist eher die Antwort unvollständig als die halbe Karte abgebaut – dann nichts löschen.
    const prev = (await query(`SELECT count FROM osm_imports WHERE ok AND areas = $1 ORDER BY finished_at DESC LIMIT 1`, [areasKey])).rows[0];
    if (prev && seen < prev.count * 0.5) throw new Error(`Nur ${seen} statt bisher ${prev.count} Automaten erhalten, alter Stand bleibt.`);

    const removed = (await query('DELETE FROM osm_machines WHERE import_id <> $1', [run])).rowCount;
    await query('UPDATE osm_imports SET finished_at = now(), ok = true, count = $2 WHERE id = $1', [run, seen]);
    log(`OSM-Import fertig: ${seen} Automaten, ${removed} entfernt.`);
    return { ok: true, count: seen, removed };
  } catch (e) {
    await query('UPDATE osm_imports SET finished_at = now(), ok = false, error = $2 WHERE id = $1', [run, e.message.slice(0, 500)]);
    throw e;
  }
}

// Ist ein automatischer Import fällig? (now als Parameter, damit es sich testen lässt)
async function isDue(now = new Date()) {
  const { areas, days } = settings();
  if (!days) return false;
  const r = (await query(
    `SELECT (SELECT max(finished_at) FROM osm_imports WHERE ok AND areas = $1) AS last_ok,
            (SELECT max(started_at) FROM osm_imports) AS last_try,
            (SELECT count(*) FROM osm_machines)::int AS n`, [areas.join(',')])).rows[0];
  const h = ms => ms / 3600000;
  // 12 Stunden Spielraum, damit der Wochenrhythmus nicht jede Woche eine Nacht nach hinten rutscht
  if (r.last_ok && h(now - r.last_ok) < days * 24 - 12) return false;
  if (r.last_try && h(now - r.last_try) < RETRY_AFTER_H) return false;
  if (!r.n) return true; // noch gar keine Daten: sofort
  return now.getUTCHours() >= NIGHT[0] && now.getUTCHours() < NIGHT[1];
}

function schedule() {
  if (!settings().days) return;
  const check = () => isDue()
    .then(due => due && runImport())
    .catch(e => console.warn('OSM-Import fehlgeschlagen:', e.message));
  setTimeout(check, 2 * 60 * 1000).unref();
  setInterval(check, 60 * 60 * 1000).unref();
}

// Für die Karte: Automaten in den angefragten Rasterzellen (Zellen wie im Browser, config.osm.cellDeg)
async function cellsFor(keys) {
  const CELL = config.osm.cellDeg;
  const cells = keys.map(k => k.split(':').map(Number));
  const ys = cells.map(c => c[0]), xs = cells.map(c => c[1]);
  const [s, w, n, e] = [Math.min(...ys) * CELL, Math.min(...xs) * CELL, (Math.max(...ys) + 1) * CELL, (Math.max(...xs) + 1) * CELL];
  const r = await query(
    `SELECT osm_type, osm_id, lat, lng, tags FROM osm_machines
     WHERE point(lng, lat) <@ box(point($1, $2), point($3, $4))`, [w, s, e, n]);
  const out = Object.fromEntries(keys.map(k => [k, []]));
  for (const m of r.rows) {
    const key = `${Math.floor(m.lat / CELL)}:${Math.floor(m.lng / CELL)}`;
    if (out[key]) out[key].push({ type: m.osm_type, id: Number(m.osm_id), lat: m.lat, lon: m.lng, tags: m.tags });
  }
  return out;
}

module.exports = { cellsFor, runImport, isDue, schedule, settings, errors };
