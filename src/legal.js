'use strict';
// Impressum und Datenschutzerklärung. Die Vorlagen liegen in legal/, die persönlichen Angaben
// kommen aus Umgebungsvariablen (.env auf dem Server), damit sie nicht im öffentlichen Repo stehen.
// Fehlt eine Angabe, steht auf der Seite ein deutlich markierter Platzhalter.
const fs = require('fs');
const path = require('path');
const config = require('./config');
const tiles = require('./tiles');
const geocode = require('./geocode');

const FIELDS = {
  name:   { env: 'LEGAL_NAME',     label: 'Vor- und Nachname', required: true },
  street: { env: 'LEGAL_STREET',   label: 'Straße und Hausnummer', required: true },
  city:   { env: 'LEGAL_CITY',     label: 'PLZ und Ort', required: true },
  email:  { env: 'LEGAL_EMAIL',    label: 'E-Mail-Adresse', required: true },
  phone:  { env: 'LEGAL_PHONE',    label: 'Telefon', required: false },
  hoster: { env: 'LEGAL_HOSTER',   label: 'Hosting-Anbieter mit Anschrift', required: true },
};

const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const todo = label => `<mark class="todo">[${esc(label)} eintragen]</mark>`;

// Abschnitt „Kartenbilder“ passend zum eingestellten Kartenanbieter (src/tiles.js)
function tilesParagraph(l) {
  const who = l.who ? esc(l.who) : todo('TILE_PROVIDER_NAME');
  const fromWho = l.fromWho ? esc(l.fromWho) : todo('TILE_PROVIDER_NAME');
  const address = l.address ? esc(l.address) : todo('TILE_PROVIDER_ADDRESS');
  const link = l.privacyUrl && /^https:\/\//.test(l.privacyUrl)
    ? `<a href="${esc(l.privacyUrl)}" rel="noopener">Datenschutzhinweise des Anbieters</a>` : todo('TILE_PRIVACY_URL');
  return `Die Kartenbilder lädt dein Browser direkt von ${fromWho} (${address}). `
    + `Dabei erhält ${who} deine IP-Adresse und den angezeigten Kartenausschnitt. `
    + (l.transfer ? esc(l.transfer) + ' ' : '')
    + 'Rechtsgrundlage ist Art. 6 Abs. 1 lit. f DSGVO (Darstellung der Karte, ohne die der Dienst nicht funktioniert). '
    + `Details: ${link}.`;
}

function values() {
  const v = {};
  for (const [key, f] of Object.entries(FIELDS)) {
    const raw = (process.env[f.env] || '').trim();
    if (raw && key === 'email') v[key] = `<a href="mailto:${esc(raw)}">${esc(raw)}</a>`;
    else v[key] = raw ? esc(raw) : null;
  }
  v.retention = String(config.photo.retentionDays);
  v.backupDays = String(Number(process.env.BACKUP_KEEP_DAYS) || 14);
  v.tiles = tilesParagraph(tiles.resolve().legal);
  const geo = geocode.settings();
  v.geocoder = geo.name ? esc(geo.name) : todo('GEOCODER_NAME');
  v.geocodeDays = String(geo.cacheDays);
  v.stand = esc(process.env.LEGAL_STAND || new Date().toLocaleDateString('de-DE', { month: 'long', year: 'numeric' }));
  return v;
}

function missing() {
  return Object.values(FIELDS).filter(f => f.required && !(process.env[f.env] || '').trim()).map(f => f.env);
}

const cache = new Map();
function render(page) {
  if (config.isProd && cache.has(page)) return cache.get(page);
  const v = values();
  let html = fs.readFileSync(path.join(config.root, 'legal', `${page}.html`), 'utf8');
  // Optionale Blöcke: <!--if:phone-->…<!--/if:phone-->
  html = html.replace(/<!--if:(\w+)-->([\s\S]*?)<!--\/if:\1-->/g, (_, key, inner) => (v[key] ? inner : ''));
  html = html.replace(/\{\{(\w+)\}\}/g, (_, key) =>
    v[key] ?? `<mark class="todo">[${esc(FIELDS[key]?.label || key)} eintragen]</mark>`);
  cache.set(page, html);
  return html;
}

function routes(app) {
  for (const page of ['impressum', 'datenschutz']) {
    app.get(`/${page}`, (_req, res) => {
      res.set('Cache-Control', config.isProd ? 'public, max-age=3600' : 'no-store');
      res.type('html').send(render(page));
    });
  }
}

module.exports = { routes, missing, render };
