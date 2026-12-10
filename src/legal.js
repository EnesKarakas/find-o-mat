'use strict';
// Impressum und Datenschutzerklärung. Die Vorlagen liegen in legal/, die persönlichen Angaben
// kommen aus Umgebungsvariablen (.env auf dem Server), damit sie nicht im öffentlichen Repo stehen.
// Fehlt eine Angabe, steht auf der Seite ein deutlich markierter Platzhalter.
const fs = require('fs');
const path = require('path');
const config = require('./config');

const FIELDS = {
  name:   { env: 'LEGAL_NAME',     label: 'Vor- und Nachname', required: true },
  street: { env: 'LEGAL_STREET',   label: 'Straße und Hausnummer', required: true },
  city:   { env: 'LEGAL_CITY',     label: 'PLZ und Ort', required: true },
  email:  { env: 'LEGAL_EMAIL',    label: 'E-Mail-Adresse', required: true },
  phone:  { env: 'LEGAL_PHONE',    label: 'Telefon', required: false },
  hoster: { env: 'LEGAL_HOSTER',   label: 'Hosting-Anbieter mit Anschrift', required: true },
};

const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function values() {
  const v = {};
  for (const [key, f] of Object.entries(FIELDS)) {
    const raw = (process.env[f.env] || '').trim();
    if (raw && key === 'email') v[key] = `<a href="mailto:${esc(raw)}">${esc(raw)}</a>`;
    else v[key] = raw ? esc(raw) : null;
  }
  v.retention = String(config.photo.retentionDays);
  v.backupDays = String(Number(process.env.BACKUP_KEEP_DAYS) || 14);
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
