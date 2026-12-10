'use strict';

// ---------- Kategorien ----------
const CATS = {
  snacks:     { label: 'Snacks',      icon: '🍫', color: '#f4a261' },
  drinks:     { label: 'Getränke',    icon: '🥤', color: '#7cc3e8' },
  coffee:     { label: 'Kaffee',      icon: '☕', color: '#c9a27e' },
  cigarettes: { label: 'Zigaretten',  icon: '🚬', color: '#b8b2a7' },
  regional:   { label: 'Regional',    icon: '🥚', color: '#a8d672' },
  tickets:    { label: 'Tickets',     icon: '🎫', color: '#c7a6ee' },
  condoms:    { label: 'Kondome',     icon: '💗', color: '#f29cc4' },
  other:      { label: 'Sonstiges',   icon: '📦', color: '#c3ccd1' },
};
// OSM-Wert "vending=*" → eigene Kategorie
const OSM_MAP = {
  sweets: 'snacks', food: 'snacks', snacks: 'snacks', chewing_gum: 'snacks', ice_cream: 'snacks', pizza: 'snacks', bread: 'snacks', bakery: 'snacks',
  drinks: 'drinks', water: 'drinks', beverages: 'drinks', beer: 'drinks', soft_drinks: 'drinks',
  coffee: 'coffee', hot_drinks: 'coffee',
  cigarettes: 'cigarettes', tobacco: 'cigarettes',
  eggs: 'regional', milk: 'regional', cheese: 'regional', meat: 'regional', sausages: 'regional', potatoes: 'regional',
  honey: 'regional', fruit: 'regional', vegetables: 'regional', farm: 'regional', noodles: 'regional',
  public_transport_tickets: 'tickets', tickets: 'tickets',
  condoms: 'condoms',
};
// Parkscheinautomaten (in Städten > 80 % aller Einträge), Pfandrücknahme usw. ausblenden
const OSM_SKIP = new Set(['excrement_bags', 'parcel_pickup', 'parcel_mail_in', 'parking_tickets', 'bottle_return', 'fuel', 'electricity', 'water_refill']);
const PRODUCT_DE = {
  sweets: 'Süßigkeiten', drinks: 'Getränke', food: 'Snacks', snacks: 'Snacks', coffee: 'Kaffee', hot_drinks: 'Heißgetränke',
  cigarettes: 'Zigaretten', tobacco: 'Tabak', condoms: 'Kondome', eggs: 'Eier', milk: 'Milch', cheese: 'Käse', meat: 'Fleisch',
  sausages: 'Wurst', potatoes: 'Kartoffeln', honey: 'Honig', fruit: 'Obst', vegetables: 'Gemüse', bread: 'Brot', pizza: 'Pizza',
  ice_cream: 'Eis', water: 'Wasser', beer: 'Bier', public_transport_tickets: 'Fahrkarten', toys: 'Spielzeug', newspapers: 'Zeitungen',
  bicycle_tube: 'Fahrradschläuche', syringes: 'Spritzen (Drogenhilfe)', chewing_gum: 'Kaugummi', flowers: 'Blumen', noodles: 'Nudeln',
  photos: 'Passfotos', stamps: 'Briefmarken', sim_cards: 'SIM-Karten', masks: 'Masken', farm: 'Hofprodukte',
};
const productsDe = v => v.split(';').map(s => s.trim()).filter(s => s && !OSM_SKIP.has(s))
  .map(s => PRODUCT_DE[s] || s.replace(/_/g, ' ')).join(', ');
const PAY_LABEL = { cash: 'Bargeld', card: 'Karte', app: 'App' };

// ---------- Zustand ----------
const state = {
  items: new Map(),           // id -> item
  filter: new Set(),          // leer = alle
  loadedCells: new Set(),     // OSM-Rasterzellen
  me: null,
};
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
};
// Leer = gleicher Server. Für eine spätere App-Version auf die Server-Adresse setzen.
const API = window.FOM_API || '';
const voterId = store.get('voterId', null) || (() => {
  const id = (crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2));
  store.set('voterId', id); return id;
})();
const myVotes = store.get('votes', {});

const $ = s => document.querySelector(s);
const el = (tag, attrs = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') n.className = v;
    else if (k === 'style') n.style.cssText = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, v);
  }
  for (const c of kids.flat()) if (c != null) n.append(c);
  return n;
};

// ---------- Karte ----------
const last = store.get('view', { lat: 52.5208, lng: 13.4094, z: 15 });
const map = L.map('map', { zoomControl: false, attributionControl: true }).setView([last.lat, last.lng], last.z);
// Kartenanbieter kommt vom Server (/config.js, eingestellt über TILE_PROVIDER in .env)
const TILES = window.FOM_CONFIG?.tiles || {
  url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png', maxZoom: 19,
  attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
};
L.tileLayer(TILES.url, {
  maxZoom: TILES.maxZoom || 19,
  tileSize: TILES.tileSize || 256,
  zoomOffset: TILES.zoomOffset || 0,
  crossOrigin: TILES.crossOrigin || false,
  attribution: TILES.attribution,
}).addTo(map);
map.setMaxZoom(TILES.maxZoom || 19);
map.attributionControl.setPrefix('<a href="/impressum">Impressum</a> · <a href="/datenschutz">Datenschutz</a>');
// Die Automaten-Daten stammen aus OpenStreetMap (ODbL): Nennung auch dann, wenn der Kartenanbieter sie nicht schon zeigt
if (!/openstreetmap/i.test(TILES.attribution || '')) {
  map.attributionControl.addAttribution('Automaten: <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">&copy; OpenStreetMap-Mitwirkende</a>');
}
// Manche Anbieter (z. B. MapTiler im kostenlosen Tarif) verlangen ihr Logo auf der Karte
if (TILES.logo) {
  const logo = L.control({ position: 'bottomleft' });
  logo.onAdd = () => el('a', { class: 'tile-logo', href: TILES.logo.href, target: '_blank', rel: 'noopener' },
    el('img', { src: TILES.logo.src, alt: TILES.logo.alt, width: '67', height: '20' }));
  logo.addTo(map);
}

const cluster = L.markerClusterGroup({
  maxClusterRadius: 48,
  showCoverageOnHover: false,
  spiderfyOnMaxZoom: true,
  disableClusteringAtZoom: 18,
  iconCreateFunction: c => {
    const n = c.getChildCount();
    const s = n < 10 ? 36 : n < 100 ? 42 : 50;
    return L.divIcon({ html: String(n), className: 'vm-cluster', iconSize: [s, s] });
  },
});
map.addLayer(cluster);

const iconCache = {};
function iconFor(item) {
  const key = item.category + (item.source === 'community' ? ':c' : '');
  if (!iconCache[key]) {
    const c = CATS[item.category] || CATS.other;
    iconCache[key] = L.divIcon({
      className: 'vm-pin' + (item.source === 'community' ? ' community' : ''),
      html: `<div style="--c:${c.color}"><span>${c.icon}</span></div>`,
      iconSize: [34, 34], iconAnchor: [17, 40],
    });
  }
  return iconCache[key];
}

function visible(item) { return state.filter.size === 0 || state.filter.has(item.category); }

function upsert(item) {
  const prev = state.items.get(item.id);
  if (prev) {
    Object.assign(prev, item);
    return;
  }
  item.marker = L.marker([item.lat, item.lng], { icon: iconFor(item), keyboard: true, title: CATS[item.category]?.label })
    .on('click', () => openDetail(item));
  state.items.set(item.id, item);
  if (visible(item)) cluster.addLayer(item.marker);
}

function applyFilter() {
  cluster.clearLayers();
  const markers = [];
  for (const it of state.items.values()) if (visible(it)) markers.push(it.marker);
  cluster.addLayers(markers);
  renderChips();
}

// ---------- Filterleiste ----------
function renderChips() {
  const counts = {};
  const b = map.getBounds();
  for (const it of state.items.values()) if (b.contains([it.lat, it.lng])) counts[it.category] = (counts[it.category] || 0) + 1;
  const box = $('#chips');
  box.replaceChildren(
    el('button', { class: 'chip', 'aria-pressed': String(state.filter.size === 0), onclick: () => { state.filter.clear(); applyFilter(); } }, 'Alle'),
    ...Object.entries(CATS).map(([k, c]) => el('button', {
      class: 'chip', 'aria-pressed': String(state.filter.has(k)),
      onclick: () => { state.filter.has(k) ? state.filter.delete(k) : state.filter.add(k); applyFilter(); },
    },
    el('span', { class: 'dot', style: `--c:${c.color}` }, c.icon), c.label,
    counts[k] ? el('span', { class: 'count' }, String(counts[k])) : null)),
  );
}

// ---------- Status ----------
let statusTimer;
function status(msg, ms = 0) {
  const s = $('#status');
  clearTimeout(statusTimer);
  if (!msg) { s.hidden = true; return; }
  s.textContent = msg; s.hidden = false;
  if (ms) statusTimer = setTimeout(() => { s.hidden = true; }, ms);
}

// ---------- Daten laden ----------
const CELL = 0.05; // Grad – muss zum Server passen
let osmAgain = false;
const OSM_TYPES = { n: 'node', w: 'way', r: 'relation' };

function osmCategory(tags) {
  const vals = (tags.vending || '').split(';').map(s => s.trim()).filter(Boolean);
  if (vals.length && vals.every(v => OSM_SKIP.has(v))) return null;
  for (const v of vals) if (OSM_MAP[v]) return OSM_MAP[v];
  return 'other';
}
function osmPayment(t) {
  const p = [];
  if (t['payment:coins'] === 'yes' || t['payment:cash'] === 'yes' || t['payment:notes'] === 'yes') p.push('cash');
  if (['payment:debit_cards', 'payment:credit_cards', 'payment:contactless', 'payment:girocard', 'payment:cards'].some(k => t[k] === 'yes')) p.push('card');
  if (t['payment:app'] === 'yes') p.push('app');
  return p;
}

let osmBusy = false;
async function loadOsm() {
  if (map.getZoom() < 13) { status('Weiter hineinzoomen, um Automaten zu laden'); return; }
  const b = map.getBounds().pad(0.2);
  const s0 = Math.floor(b.getSouth() / CELL), s1 = Math.floor(b.getNorth() / CELL);
  const w0 = Math.floor(b.getWest() / CELL), w1 = Math.floor(b.getEast() / CELL);
  const missing = [];
  for (let y = s0; y <= s1; y++) for (let x = w0; x <= w1; x++) if (!state.loadedCells.has(y + ':' + x)) missing.push([y, x]);
  if (!missing.length) { status(''); return; }
  if (osmBusy) { osmAgain = true; return; }
  osmBusy = true;
  const keys = missing.slice(0, 40).map(([y, x]) => y + ':' + x);
  status('Lade Automaten aus OpenStreetMap …');
  let ok = false;
  {
    try {
      const r = await fetch(API + '/api/osm?cells=' + keys.join(','));
      if (!r.ok) throw new Error(r.status);
      const data = await r.json();
      for (const n of Object.values(data).flat()) {
        const t = n.tags || {};
        const category = osmCategory(t);
        if (!category) continue;
        upsert({
          id: 'osm-' + (n.type || 'n') + n.id, osmId: n.id, osmType: n.type || 'n', source: 'osm', lat: n.lat, lng: n.lon, category,
          name: t.name || t.brand || t.operator || '',
          products: productsDe(t.vending || ''),
          note: t.description || t.note || '',
          payment: osmPayment(t),
          indoor: t.indoor === 'yes' || t.level != null,
          hours: t.opening_hours || '',
        });
      }
      keys.forEach(k => state.loadedCells.add(k));
      ok = true;
    } catch (e) { /* unten melden */ }
  }
  osmBusy = false;
  renderChips();
  status(ok ? '' : 'Automaten aus OpenStreetMap konnten gerade nicht geladen werden.', ok ? 0 : 6000);
  if (ok && osmAgain) { osmAgain = false; loadOsm(); }
  if (!ok) { clearTimeout(loadOsm.retry); loadOsm.retry = setTimeout(loadOsm, 20000); } // später erneut versuchen
}

async function loadCommunity() {
  const b = map.getBounds().pad(0.3);
  try {
    const r = await fetch(`${API}/api/machines?bbox=${[b.getSouth(), b.getWest(), b.getNorth(), b.getEast()].map(n => n.toFixed(5)).join(',')}`);
    if (!r.ok) throw new Error();
    for (const m of await r.json()) upsert({ ...m, source: 'community' });
    renderChips();
  } catch { /* Server offline – nur OSM */ }
}

let moveTimer;
map.on('moveend', () => {
  const c = map.getCenter();
  store.set('view', { lat: c.lat, lng: c.lng, z: map.getZoom() });
  clearTimeout(moveTimer);
  moveTimer = setTimeout(() => { loadOsm(); loadCommunity(); renderChips(); }, 350);
});

// ---------- Standort ----------
let meMarker = null;
function locate(fly = true, quiet = false) {
  if (!navigator.geolocation) { if (!quiet) status('Dein Browser unterstützt keine Standortabfrage.', 4000); return; }
  if (!quiet) status('Suche deinen Standort …');
  navigator.geolocation.getCurrentPosition(pos => {
    const ll = [pos.coords.latitude, pos.coords.longitude];
    state.me = ll;
    if (!meMarker) meMarker = L.marker(ll, { icon: L.divIcon({ className: '', html: '<div class="me-dot"></div>', iconSize: [18, 18] }), interactive: false, zIndexOffset: 1000 }).addTo(map);
    else meMarker.setLatLng(ll);
    $('#locateBtn').classList.add('active');
    status('');
    if (fly) map.flyTo(ll, Math.max(map.getZoom(), 16), { duration: .8 });
  }, err => {
    if (quiet) { status(''); return; }
    status(err.code === 1
      ? 'Standortzugriff wurde abgelehnt. Du kannst ihn in den Browsereinstellungen erlauben.'
      : 'Standort konnte nicht ermittelt werden.', 5000);
  }, { enableHighAccuracy: true, timeout: 10000, maximumAge: 30000 });
}
$('#locateBtn').addEventListener('click', () => locate(true));

// ---------- Ortssuche ----------
$('#searchForm').addEventListener('submit', async e => {
  e.preventDefault();
  const q = $('#searchInput').value.trim();
  if (!q) return;
  $('#searchInput').blur();
  status('Suche „' + q + '“ …');
  try {
    // Über den eigenen Server: der Suchdienst sieht so keine IP-Adressen, Ergebnisse werden zwischengespeichert
    const r = await fetch('/api/search?q=' + encodeURIComponent(q));
    const body = await r.json().catch(() => ({}));
    if (!r.ok) { status(body.error || 'Suche gerade nicht möglich.', 4000); return; }
    const [hit] = body.results || [];
    if (!hit) { status('Kein Ort gefunden. Versuch es mit Straße und Stadt.', 4000); return; }
    status('');
    if (hit.bbox) {
      const [s, n, w, ee] = hit.bbox;
      map.flyToBounds([[s, w], [n, ee]], { maxZoom: 16, duration: .8 });
    } else map.flyTo([hit.lat, hit.lng], 16);
  } catch { status('Suche gerade nicht möglich.', 4000); }
});

// ---------- Bottom Sheet ----------
function openSheet(content) {
  $('#sheetBody').replaceChildren(content);
  $('#sheet').hidden = false; $('#backdrop').hidden = false;
  $('#sheetBody').scrollTop = 0;
}
function closeSheet() { $('#sheet').hidden = true; $('#backdrop').hidden = true; }
$('#sheetClose').addEventListener('click', closeSheet);
$('#backdrop').addEventListener('click', closeSheet);
document.addEventListener('keydown', e => { if (e.key === 'Escape') { closeSheet(); if (document.body.classList.contains('placing')) endPlacing(); } });

// Nach unten wischen zum Schließen
(() => {
  const sheet = $('#sheet'); let y0 = null;
  sheet.addEventListener('touchstart', e => { if ($('#sheetBody').scrollTop <= 0) y0 = e.touches[0].clientY; }, { passive: true });
  sheet.addEventListener('touchmove', e => {
    if (y0 == null) return; const dy = e.touches[0].clientY - y0;
    if (dy > 0) sheet.style.transform = `translateY(${dy}px)`;
  }, { passive: true });
  sheet.addEventListener('touchend', e => {
    if (y0 == null) return; const dy = e.changedTouches[0].clientY - y0; y0 = null;
    sheet.style.transform = '';
    if (dy > 110) closeSheet();
  });
})();

function distText(item) {
  if (!state.me) return null;
  const d = map.distance(state.me, [item.lat, item.lng]);
  return fmtDist(d) + ' entfernt';
}
function ago(iso) {
  const days = Math.floor((Date.now() - new Date(iso)) / 86400000);
  return days < 1 ? 'heute' : days === 1 ? 'gestern' : days < 31 ? `vor ${days} Tagen` : new Date(iso).toLocaleDateString('de-DE');
}

function openDetail(item) {
  const c = CATS[item.category] || CATS.other;
  const facts = [];
  const fact = (k, v) => v && facts.push(el('div', {}, el('dt', {}, k), el('dd', {}, v)));
  fact('Angebot', item.products);
  fact('Bezahlung', (item.payment || []).map(p => PAY_LABEL[p]).join(', ') || 'unbekannt');
  fact('Standort', item.indoor ? 'drinnen' : null);
  fact('Öffnungszeit', item.hours);
  fact('Hinweis', item.note);
  fact('Entfernung', distText(item));
  fact('Quelle', item.source === 'osm' ? 'OpenStreetMap' : `Community, geprüft · seit ${ago(item.createdAt)}`);

  const dest = `${item.lat},${item.lng}`;
  const actions = el('div', { class: 'actions' },
    el('a', { class: 'btn primary wide', href: `https://www.google.com/maps/dir/?api=1&destination=${dest}&travelmode=walking`, target: '_blank', rel: 'noopener' },
      'Route starten'),
    el('button', { class: 'btn', type: 'button', onclick: async (e) => {
      const txt = `${c.label}-Automat: https://www.openstreetmap.org/?mlat=${item.lat}&mlon=${item.lng}#map=19/${item.lat}/${item.lng}`;
      try { if (navigator.share) await navigator.share({ text: txt }); else { await navigator.clipboard.writeText(txt); e.target.textContent = 'Link kopiert'; } } catch {}
    } }, 'Teilen'),
    item.source === 'osm'
      ? el('a', { class: 'btn', href: `https://www.openstreetmap.org/${OSM_TYPES[item.osmType] || 'node'}/${item.osmId}`, target: '_blank', rel: 'noopener' }, 'In OSM ansehen')
      : el('a', { class: 'btn', href: `https://www.openstreetmap.org/?mlat=${item.lat}&mlon=${item.lng}#map=19/${item.lat}/${item.lng}`, target: '_blank', rel: 'noopener' }, 'Größere Karte'),
  );

  let voteBox = null;
  if (item.source === 'community') {
    const voted = myVotes[item.id];
    const info = el('p', { class: 'vote-note muted' },
      `${item.works} × bestätigt, ${item.gone} × als fehlend gemeldet · zuletzt bestätigt ${ago(item.lastConfirmed)}`);
    const vote = async (v, btn) => {
      btn.disabled = true;
      try {
        const r = await fetch(`${API}/api/machines/${item.id}/vote`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ vote: v, voter: voterId }) });
        const res = await r.json();
        if (!r.ok && r.status !== 409) throw new Error(res.error);
        myVotes[item.id] = v; store.set('votes', myVotes);
        if (r.ok) Object.assign(item, res);
        openDetail(item);
      } catch (e) { btn.disabled = false; status(e.message || 'Bewertung konnte nicht gespeichert werden.', 4000); }
    };
    voteBox = el('div', {},
      info,
      voted
        ? el('p', { class: 'vote ' + (voted === 'works' ? 'ok' : 'bad') }, voted === 'works' ? 'Du hast bestätigt, dass der Automat funktioniert.' : 'Du hast gemeldet, dass der Automat fehlt.')
        : el('div', { class: 'actions' },
          el('button', { class: 'btn', type: 'button', onclick: e => vote('works', e.currentTarget) }, '👍 Funktioniert'),
          el('button', { class: 'btn', type: 'button', onclick: e => vote('gone', e.currentTarget) }, 'Nicht mehr da')),
    );
  }

  openSheet(el('div', {},
    el('div', { class: 'd-head' },
      el('div', { class: 'd-icon', style: `--c:${c.color}` }, c.icon),
      el('div', {},
        el('div', { class: 'd-cat' }, c.label + '-Automat'),
        el('h2', { id: 'sheetTitle' }, item.name || `${c.label}-Automat`))),
    el('dl', { class: 'facts' }, facts),
    actions,
    voteBox,
  ));
}

// ---------- Liste in der Nähe ----------
function fmtDist(m) {
  return m < 1000 ? `${Math.round(m / 10) * 10} m` : `${(m / 1000).toFixed(1).replace('.', ',')} km`;
}
function openList() {
  const from = state.me || [map.getCenter().lat, map.getCenter().lng];
  const rows = [];
  for (const it of state.items.values()) {
    if (!visible(it)) continue;
    rows.push([map.distance(from, [it.lat, it.lng]), it]);
  }
  rows.sort((a, b) => a[0] - b[0]);
  const top = rows.slice(0, 50);
  const filterTxt = state.filter.size ? [...state.filter].map(k => CATS[k].label).join(', ') : 'alle Kategorien';
  const walk = d => Math.max(1, Math.round(d / 80)); // ~4,8 km/h

  const list = el('ul', { class: 'near' }, top.map(([d, it]) => {
    const c = CATS[it.category] || CATS.other;
    return el('li', {}, el('button', { type: 'button', onclick: () => {
      closeSheet();
      map.flyTo([it.lat, it.lng], Math.max(map.getZoom(), 18), { duration: .6 });
      map.once('moveend', () => openDetail(it));
    } },
    el('span', { class: 'ic', style: `--c:${c.color}` }, c.icon),
    el('span', { class: 'tx' },
      el('span', { class: 'nm' }, it.name || `${c.label}-Automat`),
      el('span', { class: 'pr' }, it.products || c.label)),
    el('span', { class: 'ds' }, fmtDist(d), state.me ? el('small', {}, `${walk(d)} min zu Fuß`) : null)));
  }));

  openSheet(el('div', {},
    el('h2', { id: 'sheetTitle' }, 'In der Nähe'),
    el('p', { class: 'list-sub muted' },
      (state.me ? 'Ab deinem Standort' : 'Ab Kartenmitte (Standort nicht freigegeben)') + ` · ${filterTxt}`),
    top.length ? list : el('p', { class: 'empty muted' },
      map.getZoom() < 13 ? 'Zoom weiter hinein, damit Automaten geladen werden.' : 'Hier ist noch kein Automat bekannt. Schlag den ersten vor!'),
    store.get('mySubmissions', []).length
      ? el('button', { class: 'btn block mine-link', type: 'button', onclick: openMine }, 'Meine Vorschläge')
      : null,
  ));
}
$('#listBtn').addEventListener('click', openList);

// ---------- Eintragen ----------
function startPlacing() {
  closeSheet();
  document.body.classList.add('placing');
  $('#crosshair').hidden = false; $('#placeBar').hidden = false;
  if (map.getZoom() < 17) map.setZoom(17);
}
function endPlacing() {
  document.body.classList.remove('placing');
  $('#crosshair').hidden = true; $('#placeBar').hidden = true;
}
$('#addBtn').addEventListener('click', startPlacing);
$('#placeCancel').addEventListener('click', endPlacing);
$('#placeOk').addEventListener('click', () => {
  // Nadelspitze sitzt auf der Bildschirmmitte
  const ll = map.getCenter();
  endPlacing();
  openAddForm(ll);
});

// Foto im Browser verkleinern (spart mobile Daten; der Server kodiert es ohnehin neu
// und entfernt dabei alle Metadaten wie GPS-Position und Kameramodell).
async function shrinkPhoto(file, maxEdge = 1600) {
  try {
    const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const scale = Math.min(1, maxEdge / Math.max(bmp.width, bmp.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bmp.width * scale);
    canvas.height = Math.round(bmp.height * scale);
    canvas.getContext('2d').drawImage(bmp, 0, 0, canvas.width, canvas.height);
    bmp.close?.();
    const blob = await new Promise(r => canvas.toBlob(r, 'image/jpeg', 0.85));
    return blob || file;
  } catch {
    return file; // Format kann der Browser nicht dekodieren: Original senden
  }
}

function openAddForm(ll) {
  const frag = $('#addTpl').content.cloneNode(true);
  frag.querySelector('[data-coords]').textContent =
    `${ll.lat.toFixed(5).replace('.', ',')}° N, ${ll.lng.toFixed(5).replace('.', ',')}° O`;
  const grid = frag.querySelector('[data-catgrid]');
  for (const [k, c] of Object.entries(CATS)) {
    grid.append(el('label', { class: 'cat-opt' },
      el('input', { type: 'radio', name: 'category', value: k, id: 'cat-' + k }),
      el('span', {}, el('b', { style: `--c:${c.color}` }, c.icon), c.label)));
  }
  const form = frag.querySelector('#addForm');
  const err = frag.querySelector('[data-error]');
  const photoInput = frag.querySelector('#fPhoto');
  const preview = frag.querySelector('[data-photo-preview]');
  const empty = frag.querySelector('[data-photo-empty]');
  const pick = frag.querySelector('[data-photo-pick]');
  let photo = null;

  photoInput.addEventListener('change', async () => {
    const file = photoInput.files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) { err.textContent = 'Bitte ein Foto auswählen.'; err.hidden = false; return; }
    err.hidden = true;
    pick.classList.add('busy');
    photo = await shrinkPhoto(file);
    if (preview.src) URL.revokeObjectURL(preview.src);
    preview.src = URL.createObjectURL(photo);
    preview.hidden = false; empty.hidden = true;
    pick.classList.remove('busy'); pick.classList.add('has-photo');
  });

  const fail = msg => { err.textContent = msg; err.hidden = false; err.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); };

  form.addEventListener('submit', async e => {
    e.preventDefault();
    const fd = new FormData(form);
    if (!fd.get('category')) return fail('Bitte wähle aus, was der Automat verkauft.');
    if (!photo) return fail('Bitte mach ein Foto vom Automaten. Damit prüfen wir den Vorschlag.');
    const btn = form.querySelector('[type=submit]');
    btn.disabled = true; btn.textContent = 'Sende …'; err.hidden = true;

    const body = new FormData();
    body.append('lat', ll.lat); body.append('lng', ll.lng);
    for (const k of ['category', 'name', 'products', 'note']) body.append(k, fd.get(k) || '');
    body.append('payment', fd.getAll('payment').join(','));
    body.append('indoor', fd.get('indoor') === 'on');
    body.append('device', voterId);
    body.append('photo', photo, 'automat.jpg');

    try {
      const r = await fetch(API + '/api/submissions', { method: 'POST', body });
      const res = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(res.error || 'Senden fehlgeschlagen. Bitte erneut versuchen.');
      const mine = store.get('mySubmissions', []);
      mine.unshift({ id: res.id, category: fd.get('category'), name: fd.get('name') || '', at: new Date().toISOString() });
      store.set('mySubmissions', mine.slice(0, 50));
      openThanks();
    } catch (e2) {
      fail(e2.message === 'Failed to fetch' ? 'Keine Verbindung zum Server. Bitte später erneut versuchen.' : e2.message);
      btn.disabled = false; btn.textContent = 'Vorschlag senden';
    }
  });
  openSheet(frag);
}

function openThanks() {
  openSheet(el('div', { class: 'thanks' },
    el('div', { class: 'thanks-icon', 'aria-hidden': 'true' }, '✓'),
    el('h2', { id: 'sheetTitle' }, 'Danke für deinen Vorschlag!'),
    el('p', {}, 'Wir prüfen den Automaten anhand deines Fotos. Nach der Freigabe erscheint er für alle auf der Karte.'),
    el('div', { class: 'actions' },
      el('button', { class: 'btn', type: 'button', onclick: openMine }, 'Meine Vorschläge'),
      el('button', { class: 'btn primary', type: 'button', onclick: closeSheet }, 'Zurück zur Karte')),
  ));
}

// ---------- Meine Vorschläge ----------
const STATUS_DE = {
  pending:  ['In Prüfung', 'st-pending'],
  approved: ['Freigegeben', 'st-ok'],
  rejected: ['Nicht übernommen', 'st-bad'],
};
async function openMine() {
  const mine = store.get('mySubmissions', []);
  const body = el('div', {},
    el('h2', { id: 'sheetTitle' }, 'Meine Vorschläge'),
    el('p', { class: 'list-sub muted' }, 'Gespeichert auf diesem Gerät.'));
  if (!mine.length) {
    body.append(el('p', { class: 'empty muted' }, 'Du hast noch keinen Automaten vorgeschlagen.'));
    return openSheet(body);
  }
  const list = el('ul', { class: 'near mine' });
  body.append(list);
  openSheet(body);
  let statuses = {};
  try {
    const r = await fetch(API + '/api/submissions/status?ids=' + mine.map(m => m.id).join(','));
    if (r.ok) for (const s of await r.json()) statuses[s.id] = s;
  } catch { /* offline: Status unbekannt */ }
  list.replaceChildren(...mine.map(m => {
    const c = CATS[m.category] || CATS.other;
    const s = statuses[m.id];
    const [label, cls] = s ? STATUS_DE[s.status] || STATUS_DE.pending : ['Status unbekannt', 'st-pending'];
    return el('li', {}, el('div', { class: 'row' },
      el('span', { class: 'ic', style: `--c:${c.color}` }, c.icon),
      el('span', { class: 'tx' },
        el('span', { class: 'nm' }, m.name || `${c.label}-Automat`),
        el('span', { class: 'pr' }, `vorgeschlagen ${ago(m.at)}`)),
      el('span', { class: 'pill ' + cls }, label)));
  }));
}

// ---------- Start ----------
renderChips();
loadOsm();
loadCommunity();
locate(true, true); // beim Öffnen direkt zum eigenen Standort springen (Fehler still)
