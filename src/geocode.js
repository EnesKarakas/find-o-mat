'use strict';
// Ortssuche über den eigenen Server. Der Browser fragt /api/search, der Server fragt den Suchdienst
// (Standard: Nominatim der OpenStreetMap Foundation). Vorteile:
//   - Der Suchdienst sieht keine IP-Adressen der Nutzer.
//   - Ergebnisse werden zwischengespeichert, gleiche Suchen belasten den Dienst nicht erneut.
//   - Höchstens 1 Anfrage pro Sekunde an den Dienst, egal wie viele Nutzer suchen
//     (Pflicht laut https://operations.osmfoundation.org/policies/nominatim/).
//   - Der Dienst lässt sich über GEOCODER_URL wechseln, ohne die Seite neu auszuliefern.
//
// GEOCODER_URL          Nominatim-kompatible Such-Adresse (Standard: https://nominatim.openstreetmap.org/search)
// GEOCODER_NAME         Name des Dienstes für die Datenschutzerklärung
// GEOCODER_EMAIL        Kontakt-Adresse, die Nominatim bei vielen Anfragen gern mitgeschickt bekommt (optional)
// GEOCODER_CACHE_DAYS   Wie lange Suchergebnisse gespeichert bleiben (Standard 7)
const { query } = require('./db');

const DEFAULT_URL = 'https://nominatim.openstreetmap.org/search';
const env = () => process.env;
const settings = () => {
  const url = (env().GEOCODER_URL || '').trim() || DEFAULT_URL;
  return {
  url,
  // Bei einem anderen Dienst muss der Name für die Datenschutzerklärung gesetzt werden
  name: env().GEOCODER_NAME || (url === DEFAULT_URL ? 'Nominatim der OpenStreetMap Foundation' : null),
  email: env().GEOCODER_EMAIL || '',
  cacheDays: Number(env().GEOCODER_CACHE_DAYS) || 7,
  minIntervalMs: Number(env().GEOCODER_MIN_INTERVAL_MS) || 1100,
  };
};

// Suchbegriff vereinheitlichen, damit „Stuttgart  Hbf“ und „stuttgart hbf“ denselben Eintrag nutzen
const normalize = q => String(q ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase().slice(0, 200);

// ---------- Drossel: Anfragen nacheinander, mindestens minIntervalMs Abstand ----------
const MAX_QUEUE = 10; // mehr Wartende abweisen statt Nutzer lange warten zu lassen
let chain = Promise.resolve();
let lastStart = 0;
let queued = 0;
const sleep = ms => new Promise(r => setTimeout(r, ms));

function throttled(fn) {
  if (queued >= MAX_QUEUE) return Promise.reject(Object.assign(new Error('Suche ausgelastet'), { busy: true }));
  queued++;
  const run = chain.then(async () => {
    const wait = lastStart + settings().minIntervalMs - Date.now();
    if (wait > 0) await sleep(wait);
    lastStart = Date.now();
    queued--;
    return fn();
  });
  chain = run.catch(() => {});
  return run;
}

// ---------- Anfrage an den Suchdienst ----------
function userAgent() {
  const domain = env().DOMAIN;
  return `Find-O-Mat/1.0 (${domain ? 'https://' + domain : 'selbst gehostet'})`;
}

const num = v => { const n = Number(v); return Number.isFinite(n) ? n : null; };

async function fetchUpstream(q) {
  const s = settings();
  const u = new URL(s.url);
  u.searchParams.set('format', 'json');
  u.searchParams.set('limit', '5');
  u.searchParams.set('accept-language', 'de');
  u.searchParams.set('q', q);
  if (s.email) u.searchParams.set('email', s.email);
  // Bewusst nur diese Header: keine IP, keine Cookies, nichts vom Nutzer
  const r = await fetch(u, { headers: { 'User-Agent': userAgent(), Accept: 'application/json' }, signal: AbortSignal.timeout(10000) });
  if (!r.ok) throw new Error('Suchdienst ' + r.status);
  const data = await r.json();
  if (!Array.isArray(data)) throw new Error('Unerwartete Antwort des Suchdienstes');
  return data.slice(0, 5).map(h => {
    const lat = num(h.lat), lng = num(h.lon);
    const bb = Array.isArray(h.boundingbox) ? h.boundingbox.map(num) : null; // [s, n, w, e]
    return lat === null || lng === null ? null : {
      name: String(h.display_name || '').slice(0, 300),
      lat, lng,
      bbox: bb && bb.length === 4 && bb.every(v => v !== null) ? bb : null,
    };
  }).filter(Boolean);
}

// ---------- Suche mit Zwischenspeicher ----------
const inFlight = new Map(); // gleiche Suche gleichzeitig: nur eine Anfrage an den Dienst

async function search(rawQuery) {
  const q = normalize(rawQuery);
  const { cacheDays } = settings();
  const hit = await query(
    `SELECT results FROM geocode_cache WHERE query = $1 AND fetched_at > now() - make_interval(days => $2)`, [q, cacheDays]);
  if (hit.rows[0]) return { results: hit.rows[0].results, cached: true };

  if (!inFlight.has(q)) {
    const job = throttled(() => fetchUpstream(q)).then(async results => {
      await query(
        `INSERT INTO geocode_cache (query, results, fetched_at) VALUES ($1, $2, now())
         ON CONFLICT (query) DO UPDATE SET results = excluded.results, fetched_at = excluded.fetched_at`,
        [q, JSON.stringify(results)]);
      return results;
    }).finally(() => inFlight.delete(q));
    inFlight.set(q, job);
  }
  return { results: await inFlight.get(q), cached: false };
}

async function purgeCache() {
  const r = await query(`DELETE FROM geocode_cache WHERE fetched_at < now() - make_interval(days => $1)`, [settings().cacheDays]);
  return r.rowCount;
}

// Prüft die Einstellung beim Start (leere Liste = in Ordnung)
function errors() {
  try {
    const u = new URL(settings().url);
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
    if (u.protocol !== 'https:' && !(local && u.protocol === 'http:')) return ['GEOCODER_URL muss mit https:// beginnen.'];
  } catch { return ['GEOCODER_URL ist keine gültige Adresse.']; }
  return [];
}

module.exports = { search, normalize, purgeCache, settings, errors };
