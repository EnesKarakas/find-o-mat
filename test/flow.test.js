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
});
