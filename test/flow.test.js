'use strict';
// Ende-zu-Ende-Test des Freigabe-Ablaufs gegen eine eigene Test-Datenbank.
// Voraussetzung: Postgres läuft (docker compose up -d db).  Start: npm test
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { Client } = require('pg');

const BASE_URL = process.env.TEST_DATABASE_ADMIN_URL || 'postgres://findomat:findomat@localhost:5432/findomat';
const TEST_DB = 'findomat_test';
const storageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fom-test-'));
process.env.DATABASE_URL = BASE_URL.replace(/\/[^/]+$/, '/' + TEST_DB);
process.env.STORAGE_DIR = storageDir;
process.env.PORT = '0';
process.env.LIMIT_SUBMISSIONS_PER_HOUR = '100';
process.env.OSM_IMPORT_DAYS = '0'; // kein automatischer OSM-Import während der Tests

let server, base, db, auth, sharp;
const ADMIN = { email: 'pruefer@find-o-mat.test', password: require('crypto').randomBytes(16).toString('hex') };

describe('Freigabe-Ablauf', () => {
before(async () => {
  const c = new Client({ connectionString: BASE_URL });
  await c.connect();
  await c.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
  await c.query(`CREATE DATABASE ${TEST_DB}`);
  await c.end();

  ({ start: startServer } = require('../src/server'));
  db = require('../src/db');
  auth = require('../src/auth');
  sharp = require('sharp');
  server = await startServer();
  base = `http://127.0.0.1:${server.address().port}`;
  await db.query('INSERT INTO admins (email, password_hash) VALUES ($1, $2)', [ADMIN.email, await auth.hashPassword(ADMIN.password)]);
});
let startServer;

after(async () => {
  server?.closeAllConnections();
  server?.close();
  await db?.pool.end();
  fs.rmSync(storageDir, { recursive: true, force: true });
});

async function photo() {
  // Testbild mit GPS-Metadaten, die der Server entfernen muss
  return sharp({ create: { width: 2400, height: 1800, channels: 3, background: '#d33' } })
    .withMetadata({ exif: { IFD0: { Make: 'TestCam' } } })
    .jpeg().toBuffer();
}

async function submit(fields, withPhoto = true) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  if (withPhoto) fd.append('photo', new Blob([await photo()], { type: 'image/jpeg' }), 'a.jpg');
  return fetch(base + '/api/submissions', { method: 'POST', body: fd });
}

async function login() {
  const r = await fetch(base + '/api/admin/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(ADMIN),
  });
  assert.equal(r.status, 200);
  return r.headers.get('set-cookie').split(';')[0];
}
const adminFetch = (cookie, p, opts = {}) => fetch(base + '/api/admin' + p, {
  ...opts, headers: { Cookie: cookie, 'Content-Type': 'application/json', 'X-Requested-With': 'find-o-mat', ...(opts.headers || {}) },
});
const bbox = '48.70,8.90,48.80,9.10';
const publicIds = async () => (await (await fetch(`${base}/api/machines?bbox=${bbox}`)).json()).map(m => m.id);

test('Vorschlag ohne Foto wird abgelehnt', async () => {
  const r = await submit({ lat: 48.75, lng: 9.0, category: 'snacks' }, false);
  assert.equal(r.status, 400);
  assert.match((await r.json()).error, /Foto/);
});

test('Vorschlag mit ungültiger Kategorie wird abgelehnt', async () => {
  const r = await submit({ lat: 48.75, lng: 9.0, category: 'waffen' });
  assert.equal(r.status, 400);
});

test('Vorschlag → unsichtbar → Admin gibt frei → öffentlich', async () => {
  const r = await submit({ lat: 48.751, lng: 9.001, category: 'cigarettes', name: 'Testautomat', payment: 'cash,card', device: 'dev-1' });
  assert.equal(r.status, 202);
  const { id, status } = await r.json();
  assert.equal(status, 'pending');

  assert.ok(!(await publicIds()).includes(id), 'offener Vorschlag darf nicht öffentlich sein');

  const st = await (await fetch(`${base}/api/submissions/status?ids=${id}`)).json();
  assert.equal(st[0].status, 'pending');

  // Foto nur mit Anmeldung
  assert.equal((await fetch(`${base}/api/admin/machines/${id}/photo`)).status, 401);
  const cookie = await login();
  const ph = await adminFetch(cookie, `/machines/${id}/photo`);
  assert.equal(ph.status, 200);
  const meta = await sharp(Buffer.from(await ph.arrayBuffer())).metadata();
  assert.ok(Math.max(meta.width, meta.height) <= 1600, 'Foto wird verkleinert');
  assert.equal(meta.exif, undefined, 'EXIF-Daten werden entfernt');

  const queue = await (await adminFetch(cookie, '/machines?view=pending')).json();
  assert.ok(queue.some(m => m.id === id));

  // Ohne CSRF-Header keine Änderung
  const noHeader = await fetch(`${base}/api/admin/machines/${id}`, {
    method: 'PATCH', headers: { Cookie: cookie, 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'approve' }),
  });
  assert.equal(noHeader.status, 403);

  const ok = await adminFetch(cookie, `/machines/${id}`, { method: 'PATCH', body: JSON.stringify({ action: 'approve', fields: { name: 'Geprüfter Automat' } }) });
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).name, 'Geprüfter Automat');

  const pub = await (await fetch(`${base}/api/machines?bbox=${bbox}`)).json();
  const m = pub.find(x => x.id === id);
  assert.ok(m, 'freigegebener Automat ist öffentlich');
  assert.equal(m.photo_key, undefined);
  assert.equal(JSON.stringify(m).includes('photo'), false, 'öffentliche Daten enthalten nichts zum Foto');
  assert.equal(m.submitter_id, undefined);

  // Bewerten, doppelte Bewertung abgewiesen
  const v1 = await fetch(`${base}/api/machines/${id}/vote`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ vote: 'gone', voter: 'v1' }) });
  assert.equal(v1.status, 200);
  const v2 = await fetch(`${base}/api/machines/${id}/vote`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ vote: 'gone', voter: 'v1' }) });
  assert.equal(v2.status, 409);
  const reported = await (await adminFetch(cookie, '/machines?view=reported')).json();
  assert.ok(reported.some(x => x.id === id), 'Meldung erscheint beim Admin');
});

test('Ablehnen löscht das Foto und hält den Eintrag privat', async () => {
  const r = await submit({ lat: 48.752, lng: 9.002, category: 'drinks', device: 'dev-2' });
  const { id } = await r.json();
  const cookie = await login();
  const key = (await db.query('SELECT photo_key FROM machines WHERE id = $1', [id])).rows[0].photo_key;
  assert.ok(fs.existsSync(path.join(storageDir, key)));

  const noReason = await adminFetch(cookie, `/machines/${id}`, { method: 'PATCH', body: JSON.stringify({ action: 'reject', note: 'Kein Automat erkennbar' }) });
  assert.equal(noReason.status, 200);
  assert.ok(!fs.existsSync(path.join(storageDir, key)), 'Foto gelöscht');
  assert.ok(!fs.existsSync(path.join(storageDir, key.replace('.jpg', '_t.jpg'))), 'Vorschau gelöscht');
  assert.ok(!(await publicIds()).includes(id));
  const st = await (await fetch(`${base}/api/submissions/status?ids=${id}`)).json();
  assert.equal(st[0].status, 'rejected');

  // Zweite Entscheidung auf denselben Stand wird abgewiesen
  const again = await adminFetch(cookie, `/machines/${id}`, { method: 'PATCH', body: JSON.stringify({ action: 'reject' }) });
  assert.equal(again.status, 409);
});

test('Falsches Passwort und Abmelden', async () => {
  const bad = await fetch(base + '/api/admin/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: ADMIN.email, password: 'falsch-falsch' }),
  });
  assert.equal(bad.status, 401);
  const cookie = await login();
  assert.equal((await adminFetch(cookie, '/me')).status, 200);
  await adminFetch(cookie, '/logout', { method: 'POST' });
  assert.equal((await adminFetch(cookie, '/me')).status, 401);
});

test('Impressum und Datenschutz: Angaben aus der Umgebung, maskiert, Platzhalter für Fehlendes', async () => {
  process.env.LEGAL_NAME = 'Erika <Muster>';
  process.env.LEGAL_EMAIL = 'kontakt@example.de';
  delete process.env.LEGAL_STREET;
  delete process.env.LEGAL_PHONE;
  const imp = await (await fetch(base + '/impressum')).text();
  assert.match(imp, /Erika &lt;Muster&gt;/);
  assert.match(imp, /mailto:kontakt@example\.de/);
  assert.match(imp, /\[Straße und Hausnummer eintragen\]/);
  assert.doesNotMatch(imp, /Telefon:/, 'leere Telefonnummer wird ausgeblendet');
  assert.doesNotMatch(imp, /\{\{/);
  const ds = await fetch(base + '/datenschutz');
  assert.equal(ds.status, 200);
  const dsText = await ds.text();
  assert.match(dsText, /90 Tage nach der Freigabe/);
  assert.match(dsText, /nach\s+14 Tagen gelöscht/);
  assert.match(dsText, /Zugriffe auf die Seite werden nicht protokolliert/);
});

test('Fotos freigegebener Einträge werden nach Ablauf der Frist gelöscht', async () => {
  const { id } = await (await submit({ lat: 48.753, lng: 9.003, category: 'coffee', device: 'dev-3' })).json();
  const cookie = await login();
  await adminFetch(cookie, `/machines/${id}`, { method: 'PATCH', body: JSON.stringify({ action: 'approve' }) });
  const key = (await db.query('SELECT photo_key FROM machines WHERE id = $1', [id])).rows[0].photo_key;
  const { purgeOldPhotos } = require('../src/cleanup');

  assert.equal(await purgeOldPhotos(), 0, 'frisch freigegebene Fotos bleiben');
  await db.query(`UPDATE machines SET reviewed_at = now() - interval '91 days' WHERE id = $1`, [id]);
  assert.equal(await purgeOldPhotos(), 1);
  assert.ok(!fs.existsSync(path.join(storageDir, key)));
  assert.ok(!fs.existsSync(path.join(storageDir, key.replace('.jpg', '_t.jpg'))));
  const row = (await db.query('SELECT status, photo_key FROM machines WHERE id = $1', [id])).rows[0];
  assert.equal(row.status, 'approved', 'Automat bleibt auf der Karte');
  assert.equal(row.photo_key, null);
});

test('Sicherheit: manipulierte Anfragen werden abgewiesen, ohne Serverfehler', async () => {
  // Vertauschte Kartenecken dürfen die Größenbegrenzung nicht umgehen
  assert.equal((await fetch(`${base}/api/machines?bbox=90,180,-90,-180`)).status, 400);
  // OSM-Proxy: weit auseinanderliegende Zellen (Abfrage über die halbe Welt) und Zellen außerhalb der Erde
  assert.equal((await fetch(`${base}/api/osm?cells=0:0,1000:3000`)).status, 400);
  assert.equal((await fetch(`${base}/api/osm?cells=9999:0`)).status, 400);
  // Zu große JSON-Anfrage: 413 statt Serverfehler
  const big = await fetch(`${base}/api/machines/${require('crypto').randomUUID()}/vote`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ x: 'a'.repeat(30000) }) });
  assert.equal(big.status, 413);
  // Kaputt kodierter Cookie: abgemeldet statt Serverfehler
  assert.equal((await fetch(base + '/api/admin/me', { headers: { Cookie: 'fom_admin=%E0%A4%A' } })).status, 401);
  // Kaputte URL-Kodierung
  assert.ok((await fetch(base + '/%E0%A4%A')).status < 500);
  // Unsinnige Seitenzahlen im Admin-Bereich
  const cookie = await login();
  assert.equal((await adminFetch(cookie, '/machines?limit=-5&offset=1e400')).status, 200);
  // Sicherheits-Header
  const h = (await fetch(base + '/')).headers;
  assert.equal(h.get('x-frame-options'), 'DENY');
  assert.match(h.get('content-security-policy'), /script-src 'self'/);
});

test('Sicherheit: nur echte Fotos (JPEG/PNG/WebP) werden verarbeitet', async () => {
  const send = async (buf, type, name) => {
    const fd = new FormData();
    for (const [k, v] of Object.entries({ lat: 48.751, lng: 9.001, category: 'snacks', device: 'dev-sec' })) fd.append(k, v);
    fd.append('photo', new Blob([buf], { type }), name);
    return fetch(base + '/api/submissions', { method: 'POST', body: fd });
  };
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="900" height="900"><rect width="900" height="900" fill="red"/></svg>';
  assert.equal((await send(svg, 'image/jpeg', 'tarnung.jpg')).status, 400, 'SVG als JPG getarnt');
  const tiff = await sharp({ create: { width: 800, height: 600, channels: 3, background: '#0a0' } }).tiff().toBuffer();
  assert.equal((await send(tiff, 'image/tiff', 'a.tiff')).status, 400, 'TIFF');
  assert.equal((await send('kein Bild', 'image/png', 'a.png')).status, 400, 'Text als PNG');
  const png = await sharp({ create: { width: 800, height: 600, channels: 3, background: '#00a' } }).png().toBuffer();
  assert.equal((await send(png, 'image/png', 'a.png')).status, 202, 'PNG bleibt erlaubt');
});

test('Sicherheit: zwei gleichzeitige Entscheidungen – nur eine gewinnt', async () => {
  const { id } = await (await submit({ lat: 48.752, lng: 9.002, category: 'drinks', device: 'dev-race' })).json();
  const cookie = await login();
  const act = action => adminFetch(cookie, `/machines/${id}`, { method: 'PATCH', body: JSON.stringify({ action }) });
  const codes = (await Promise.all([act('approve'), act('reject')])).map(r => r.status).sort();
  assert.deepEqual(codes, [200, 409]);
});

test('Kartenanbieter: Vorlagen und Fehler in der Einstellung', () => {
  const tiles = require('../src/tiles');
  const osm = tiles.resolve({});
  assert.deepEqual(osm.errors, []);
  assert.deepEqual(osm.origins, ['https://tile.openstreetmap.org']);

  assert.match(tiles.resolve({ TILE_PROVIDER: 'maptiler' }).errors[0], /TILE_API_KEY/);
  const mt = tiles.resolve({ TILE_PROVIDER: 'maptiler', TILE_API_KEY: 'abc123' });
  assert.deepEqual(mt.errors, []);
  assert.equal(mt.url, 'https://api.maptiler.com/maps/streets-v4/{z}/{x}/{y}.png?key=abc123');
  assert.equal(mt.tileSize, 512);
  assert.equal(mt.zoomOffset, -1);
  assert.ok(mt.logo, 'kostenloser Tarif zeigt das Logo');
  assert.equal(tiles.resolve({ TILE_PROVIDER: 'maptiler', TILE_API_KEY: 'x', TILE_LOGO: 'false' }).logo, null);

  const sub = tiles.resolve({ TILE_PROVIDER: 'custom', TILE_URL: 'https://{s}.tiles.example.de/{z}/{x}/{y}.png', TILE_ATTRIBUTION: '© Beispiel' });
  assert.deepEqual(sub.errors, []);
  assert.deepEqual(sub.origins, ['https://*.tiles.example.de']);
  assert.ok(tiles.resolve({ TILE_PROVIDER: 'custom', TILE_URL: 'http://unsicher.example.de/{z}/{x}/{y}.png', TILE_ATTRIBUTION: 'x' }).errors.length);
  assert.ok(tiles.resolve({ TILE_PROVIDER: 'custom', TILE_URL: 'https://example.de/karte.png', TILE_ATTRIBUTION: 'x' }).errors.length);
  assert.ok(tiles.resolve({ TILE_PROVIDER: 'custom' }).errors.length >= 2);
  const unknown = tiles.resolve({ TILE_PROVIDER: 'gibtsnicht' });
  assert.match(unknown.errors[0], /Unbekannter TILE_PROVIDER/);
  assert.deepEqual(unknown.origins, ['https://tile.openstreetmap.org'], 'fällt sicher auf OSM zurück');
});

test('Kartenanbieter: Umstellung wirkt auf Karte, CSP und Datenschutzerklärung', async () => {
  const get = async p => { const r = await fetch(base + p); return { text: await r.text(), csp: r.headers.get('content-security-policy') }; };
  let cfg = await get('/config.js');
  assert.match(cfg.text, /^window\.FOM_CONFIG = /);
  assert.match(cfg.text, /tile\.openstreetmap\.org/);
  assert.match(cfg.csp, /img-src 'self' data: blob: https:\/\/tile\.openstreetmap\.org/);
  assert.match((await get('/datenschutz')).text, /OpenStreetMap Foundation \(St John/);

  Object.assign(process.env, { TILE_PROVIDER: 'maptiler', TILE_API_KEY: 'testkey42' });
  try {
    cfg = await get('/config.js');
    const conf = JSON.parse(cfg.text.replace(/^window\.FOM_CONFIG = /, '').replace(/;\s*$/, ''));
    assert.equal(conf.tiles.url, 'https://api.maptiler.com/maps/streets-v4/{z}/{x}/{y}.png?key=testkey42');
    assert.equal(conf.tiles.logo.href, 'https://www.maptiler.com/');
    assert.equal(conf.tiles.legal, undefined, 'Rechtstexte gehören nicht in die Browser-Konfiguration');
    assert.match(cfg.csp, /img-src 'self' data: blob: https:\/\/api\.maptiler\.com;/);
    assert.doesNotMatch(cfg.csp, /tile\.openstreetmap\.org/);
    const ds = (await get('/datenschutz')).text;
    assert.match(ds, /von der MapTiler AG \(Zugerstrasse 22, 6314 Unterägeri, Schweiz\)/);
    assert.match(ds, /Für die Schweiz besteht ein Angemessenheitsbeschluss/);
    assert.doesNotMatch(ds, /St John/);
  } finally {
    delete process.env.TILE_PROVIDER;
    delete process.env.TILE_API_KEY;
  }
});

test('Ortssuche: über den eigenen Server, zwischengespeichert, gedrosselt, ohne Nutzerdaten', async () => {
  const http = require('http');
  const geocode = require('../src/geocode');
  const calls = [];
  let fail = false, delay = 0;
  const fake = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x');
    calls.push({ q: u.searchParams.get('q'), at: Date.now(), headers: req.headers });
    if (delay) await new Promise(r => setTimeout(r, delay));
    if (fail) { res.writeHead(500); return res.end(); }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(u.searchParams.get('q') === 'nirgendwo' ? [] : [
      { display_name: 'Stuttgart Hauptbahnhof', lat: '48.784', lon: '9.181', boundingbox: ['48.78', '48.79', '9.17', '9.19'] },
      { display_name: 'ohne Koordinaten', lat: 'x', lon: '1' },
    ]));
  });
  await new Promise(r => fake.listen(0, '127.0.0.1', r));
  Object.assign(process.env, { GEOCODER_URL: `http://127.0.0.1:${fake.address().port}/search`, GEOCODER_MIN_INTERVAL_MS: '300' });
  const search = (q, headers = {}) => fetch(base + '/api/search?q=' + encodeURIComponent(q), { headers })
    .then(async r => ({ status: r.status, body: await r.json() }));
  try {
    let r = await search('Stuttgart  Hbf', { Cookie: 'fom_admin=geheim', Referer: base + '/', 'Accept-Language': 'tr' });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.results, [{ name: 'Stuttgart Hauptbahnhof', lat: 48.784, lng: 9.181, bbox: [48.78, 48.79, 9.17, 9.19] }]);
    assert.equal(r.body.cached, false);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].q, 'stuttgart hbf');
    assert.match(calls[0].headers['user-agent'], /^Find-O-Mat\//, 'Dienst muss die Anwendung erkennen können');
    for (const h of ['x-forwarded-for', 'forwarded', 'x-real-ip', 'cookie', 'referer'])
      assert.equal(calls[0].headers[h], undefined, `${h} darf nicht an den Suchdienst gehen`);
    assert.notEqual(calls[0].headers['accept-language'], 'tr', 'Browser-Sprache darf nicht durchgereicht werden');

    // Gleiche Suche anders geschrieben: aus dem Zwischenspeicher, keine neue Anfrage
    r = await search('  STUTTGART hbf ');
    assert.equal(r.body.cached, true);
    assert.equal(calls.length, 1);

    // Dieselbe neue Suche dreimal gleichzeitig: nur eine Anfrage an den Dienst
    const same = await Promise.all([search('Berlin'), search('berlin'), search('BERLIN ')]);
    assert.ok(same.every(x => x.status === 200 && x.body.results.length === 1));
    assert.equal(calls.length, 2);

    // Verschiedene Suchen gleichzeitig: der Dienst bekommt sie mit Abstand
    await Promise.all([search('Hamburg'), search('München'), search('Köln')]);
    assert.equal(calls.length, 5);
    const gaps = calls.slice(1).map((c, i) => c.at - calls[i].at);
    assert.ok(gaps.every(g => g >= 280), 'Abstände zu kurz: ' + gaps.join(', '));

    // Keine Treffer werden gespeichert, Fehler nicht
    assert.deepEqual((await search('nirgendwo')).body.results, []);
    fail = true;
    assert.equal((await search('Fehlerstadt')).status, 503);
    fail = false;
    r = await search('Fehlerstadt');
    assert.equal(r.status, 200);
    assert.equal(r.body.cached, false);

    // Ungültige Eingaben
    assert.equal((await search('a')).status, 400);
    assert.equal((await search('x'.repeat(201))).status, 400);
    assert.equal((await fetch(base + '/api/search?q=ab&q=cd')).status, 400);

    // Zu viele Wartende: abweisen statt ewig warten lassen
    Object.assign(process.env, { GEOCODER_MIN_INTERVAL_MS: '20' });
    delay = 60;
    const burst = await Promise.allSettled(Array.from({ length: 13 }, (_, i) => geocode.search('Ort ' + i)));
    const busy = burst.filter(b => b.status === 'rejected');
    assert.ok(busy.length >= 1 && busy.every(b => b.reason.busy), `abgewiesen: ${busy.length}`);
    assert.ok(burst.some(b => b.status === 'fulfilled'));
    delay = 0;

    // Alte Suchbegriffe werden gelöscht
    await db.query(`UPDATE geocode_cache SET fetched_at = now() - interval '8 days' WHERE query = 'berlin'`);
    assert.equal(await geocode.purgeCache(), 1);
    assert.equal((await db.query(`SELECT 1 FROM geocode_cache WHERE query = 'berlin'`)).rowCount, 0);

    // Der Browser darf keine fremden Dienste mehr direkt anfragen
    assert.match((await fetch(base + '/')).headers.get('content-security-policy'), /connect-src 'self';/);
    // Anderer Dienst ohne Namen: Platzhalter in der Datenschutzerklärung
    assert.match(await (await fetch(base + '/datenschutz')).text(), /Suchdienst <mark class="todo">\[GEOCODER_NAME eintragen\]/);
  } finally {
    delete process.env.GEOCODER_URL;
    delete process.env.GEOCODER_MIN_INTERVAL_MS;
    fake.close();
  }
  const ds = await (await fetch(base + '/datenschutz')).text();
  assert.match(ds, /Suchdienst Nominatim der OpenStreetMap Foundation und übermittelt dabei <strong>nur den Suchbegriff<\/strong>/);
  assert.match(ds, /höchstens 7 Tage/);
  process.env.GEOCODER_URL = 'https://nominatim.openstreetmap.org/search';
  try { assert.equal(geocode.settings().name, 'Nominatim der OpenStreetMap Foundation'); }
  finally { delete process.env.GEOCODER_URL; }
});

test('Ortssuche: falsche Einstellung wird beim Start erkannt', () => {
  const geocode = require('../src/geocode');
  const check = url => { process.env.GEOCODER_URL = url; try { return geocode.errors(); } finally { delete process.env.GEOCODER_URL; } };
  assert.deepEqual(geocode.errors(), []);
  assert.deepEqual(check('https://geo.example.de/search'), []);
  assert.deepEqual(check('http://127.0.0.1:8080/search'), []);
  assert.ok(check('http://geo.example.de/search').length);
  assert.ok(check('kein-link').length);
});

// Baut eine echte kleine OSM-PBF-Datei (Dateikopf + Datenblöcke mit DenseNodes), wie Geofabrik sie liefert
function makePbf(blocks) {
  const zlib = require('zlib');
  const vint = n => { const o = []; while (n >= 128) { o.push((n % 128) | 128); n = Math.floor(n / 128); } o.push(n); return Buffer.from(o); };
  const zig = n => (n >= 0 ? n * 2 : -n * 2 - 1);
  const bytes = (no, b) => Buffer.concat([vint(no * 8 + 2), vint(b.length), b]);
  const num = (no, n) => Buffer.concat([vint(no * 8), vint(n)]);
  const packed = (no, ns) => bytes(no, Buffer.concat(ns.map(vint)));
  const file = (type, raw) => {
    const blob = Buffer.concat([num(2, raw.length), bytes(3, zlib.deflateSync(raw))]);
    const head = Buffer.concat([bytes(1, Buffer.from(type)), num(3, blob.length)]);
    const len = Buffer.alloc(4); len.writeUInt32BE(head.length);
    return Buffer.concat([len, head, blob]);
  };
  // Mit Feldern, die der Leser überspringen muss (Begrenzung, Programmname, Zeitstempel) – wie in echten Dateien
  const header = Buffer.concat([
    bytes(1, Buffer.concat([num(1, zig(58e8)), num(2, zig(158e8)), num(3, zig(55e9)), num(4, zig(47e9))])),
    ...['OsmSchema-V0.6', 'DenseNodes'].map(f => bytes(4, Buffer.from(f))),
    bytes(5, Buffer.from('Sort.Type_then_ID')), bytes(16, Buffer.from('osmium/1.16.0')), num(32, 1765000000),
  ]);
  const data = blocks.map(nodes => {
    const strings = [''];
    const idx = x => { let i = strings.indexOf(x); if (i < 0) { strings.push(x); i = strings.length - 1; } return i; };
    const ids = [], lats = [], lons = [], kv = [];
    let pid = 0, pla = 0, plo = 0;
    for (const n of nodes) {
      const la = Math.round(n.lat * 1e7), lo = Math.round(n.lon * 1e7);
      ids.push(zig(n.id - pid)); lats.push(zig(la - pla)); lons.push(zig(lo - plo));
      pid = n.id; pla = la; plo = lo;
      for (const [k, v] of Object.entries(n.tags)) kv.push(idx(k), idx(v));
      kv.push(0);
    }
    const info = bytes(5, packed(1, nodes.map(() => 3)));   // denseinfo (Versionen), wird übersprungen
    const dense = Buffer.concat([packed(1, ids), info, packed(8, lats), packed(9, lons), packed(10, kv)]);
    const st = Buffer.concat(strings.map(x => bytes(1, Buffer.from(x))));
    return file('OSMData', Buffer.concat([bytes(1, st), bytes(2, bytes(2, dense)), num(17, 100), num(18, 1000)]));
  });
  return Buffer.concat([file('OSMHeader', header), ...data]);
}

test('OSM-Import: wöchentlich komplett von Geofabrik in die Datenbank, Karte liest nur von dort', async () => {
  const http = require('http');
  const osm = require('../src/osm');
  const vm = (id, lat, lon, tags) => ({ id, lat, lon, tags: { amenity: 'vending_machine', ...tags } });
  const full = () => [
    [vm(1, 48.78, 9.18, { vending: 'drinks', name: 'Bahnhof', 'payment:coins': 'yes', fixme: 'prüfen' }),
     { id: 7, lat: 48.7, lon: 9.1, tags: { shop: 'bakery', name: 'Bäckerei' } },
     vm(2, 48.1, 7, { vending: 'cigarettes' })],
    [{ id: 8, lat: 50, lon: 8, tags: { shop: 'kiosk' } }],                                 // Block ohne Automaten
    [vm(3, 47.5, 8.5, { vending: 'food', name: 'Ä Ö Ü ß' }), vm(12345678901, -33.9, -18.4, { vending: 'coffee' })],
  ];
  let world = full(), status = 200, cut = 0;
  const calls = [];
  const fake = http.createServer((req, res) => {
    calls.push({ url: req.url, ua: req.headers['user-agent'] });
    if (req.url === '/index.json') {
      const pbfUrl = name => `http://127.0.0.1:${fake.address().port}/${name}.osm.pbf`;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ features: [
        { properties: { id: 'germany', parent: 'europe', 'iso3166-1:alpha2': ['DE'], urls: { pbf: pbfUrl('germany') } } },
        { properties: { id: 'bremen', parent: 'germany', urls: { pbf: pbfUrl('bremen') } } },
      ] }));
    }
    if (status !== 200) { res.writeHead(status); return res.end(); }
    const file = makePbf(world);
    res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
    res.end(cut ? file.subarray(0, file.length - cut) : file);
  });
  await new Promise(r => fake.listen(0, '127.0.0.1', r));
  Object.assign(process.env, { OSM_IMPORT_INDEX_URL: `http://127.0.0.1:${fake.address().port}/index.json`, OSM_IMPORT_AREAS: 'DE', OSM_IMPORT_DAYS: '7' });
  const quiet = { log: () => {} };
  const count = async () => (await db.query('SELECT count(*)::int AS n FROM osm_machines')).rows[0].n;
  const cells = async keys => (await fetch(`${base}/api/osm?cells=${keys}`)).json();
  try {
    delete process.env.OSM_IMPORT_DAYS;
    assert.equal(osm.settings().days, 0, 'in der Entwicklung kein automatischer Import');
    process.env.OSM_IMPORT_DAYS = '7';
    assert.equal(await osm.isDue(), true, 'ohne Daten: sofort importieren');

    // Erster Import: nur Automaten, Tags verschlankt, Umlaute und große IDs/negative Koordinaten korrekt
    let r = await osm.runImport(quiet);
    assert.deepEqual(r, { ok: true, count: 4, removed: 0 });
    assert.deepEqual(calls.map(c => c.url), ['/index.json', '/germany.osm.pbf'], 'DE → Geofabrik-Gebiet germany');
    assert.ok(calls.every(c => /^Find-O-Mat\//.test(c.ua)));
    const rows = (await db.query('SELECT osm_type, osm_id::text AS id, lat, lng, tags FROM osm_machines ORDER BY osm_id')).rows;
    assert.deepEqual(rows.map(x => x.id), ['1', '2', '3', '12345678901']);
    assert.deepEqual(rows[3], { osm_type: 'n', id: '12345678901', lat: -33.9, lng: -18.4, tags: { vending: 'coffee' } });
    assert.equal(rows[2].tags.name, 'Ä Ö Ü ß');

    // Karte liest aus der Datenbank, ohne Anfrage nach außen
    const before = calls.length;
    assert.deepEqual((await cells('975:183'))['975:183'],
      [{ type: 'n', id: 1, lat: 48.78, lon: 9.18, tags: { vending: 'drinks', name: 'Bahnhof', 'payment:coins': 'yes' } }]);
    assert.equal(calls.length, before, 'Kartenanfragen dürfen keinen externen Dienst erreichen');

    // Wochenrhythmus: frisch → nicht fällig; nach einer Woche nachts → fällig, tagsüber nicht
    const at = (days, hour) => { const d = new Date(Date.now() + days * 86400000); d.setUTCHours(hour, 0, 0, 0); return d; };
    assert.equal(await osm.isDue(), false);
    assert.equal(await osm.isDue(at(3, 2)), false);
    assert.equal(await osm.isDue(at(8, 2)), true);
    assert.equal(await osm.isDue(at(8, 12)), false);

    // Zweiter Import: Gelöschtes verschwindet, Geändertes wird übernommen, Neues kommt dazu
    world = full();
    world[0] = world[0].filter(n => n.id !== 2);
    world[0][0].tags.name = 'Hauptbahnhof';
    world[1].push(vm(5, 48.5, 8, { vending: 'coffee' }));
    r = await osm.runImport(quiet);
    assert.deepEqual(r, { ok: true, count: 4, removed: 1 });
    assert.equal((await cells('975:183'))['975:183'][0].tags.name, 'Hauptbahnhof');
    assert.equal((await db.query('SELECT 1 FROM osm_machines WHERE osm_id = 2')).rowCount, 0);

    // Abgebrochener Download: Import scheitert, nichts wird gelöscht
    world = full();
    cut = 100;
    await assert.rejects(osm.runImport(quiet), /unvollständig/);
    cut = 0;
    assert.equal(await count(), 4);
    assert.equal((await db.query('SELECT ok FROM osm_imports ORDER BY id DESC LIMIT 1')).rows[0].ok, false);

    // Nach einem Fehlschlag frühestens 6 Stunden später neu versuchen (Zeiten in der Datenbank zurückdrehen)
    const night = at(0, 3);
    await db.query(`UPDATE osm_imports SET started_at = started_at - interval '10 days', finished_at = finished_at - interval '10 days' WHERE ok`);
    await db.query('UPDATE osm_imports SET started_at = $1 WHERE NOT ok', [new Date(night - 2 * 3600000)]);
    assert.equal(await osm.isDue(night), false, 'nach einem Fehlschlag nicht sofort erneut');
    await db.query('UPDATE osm_imports SET started_at = $1 WHERE NOT ok', [new Date(night - 7 * 3600000)]);
    assert.equal(await osm.isDue(night), true);

    // Server liefert keine PBF-Datei bzw. Fehler
    status = 503;
    await assert.rejects(osm.runImport(quiet), /fehlgeschlagen \(503\)/);
    status = 200;

    // Auffällig wenige Automaten: lieber alten Stand behalten
    world = [[vm(1, 48.78, 9.18, {})]];
    await assert.rejects(osm.runImport(quiet), /Nur 1 statt bisher 4/);
    assert.equal(await count(), 4);

    // Unbekanntes Gebiet: Fehler, bevor irgendetwas geladen wird
    process.env.OSM_IMPORT_AREAS = 'DE,XX';
    calls.length = 0;
    await assert.rejects(osm.runImport(quiet), /Gebiet XX bei Geofabrik nicht gefunden/);
    assert.deepEqual(calls.map(c => c.url), ['/index.json']);

    // Geofabrik-Name statt Ländercode
    world = full();
    process.env.OSM_IMPORT_AREAS = 'bremen';
    calls.length = 0;
    assert.equal((await osm.runImport(quiet)).ok, true);
    assert.deepEqual(calls.map(c => c.url), ['/index.json', '/bremen.osm.pbf']);
    process.env.OSM_IMPORT_AREAS = 'DE';

    // Zwei Importe gleichzeitig (z. B. zwei Server-Instanzen): nur einer läuft
    const both = await Promise.all([osm.runImport(quiet), osm.runImport(quiet)]);
    assert.equal(both.filter(x => x.skipped).length, 1);
    assert.equal(both.filter(x => x.ok).length, 1);

    // Einstellungen prüfen
    assert.deepEqual(osm.errors(), []);
    process.env.OSM_IMPORT_AREAS = 'DE,AT,baden-wuerttemberg';
    assert.deepEqual(osm.errors(), []);
    process.env.OSM_IMPORT_AREAS = 'DE,Deutschland';
    assert.match(osm.errors()[0], /Deutschland/);

    assert.match(await (await fetch(base + '/datenschutz')).text(), /keine Daten an OpenStreetMap übermittelt/);
  } finally {
    for (const k of ['OSM_IMPORT_INDEX_URL', 'OSM_IMPORT_AREAS']) delete process.env[k];
    process.env.OSM_IMPORT_DAYS = '0';
    fake.close();
  }
});
});
