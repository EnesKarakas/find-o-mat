'use strict';

const CATS = {
  snacks: ['Snacks', '🍫', '#f4a261'], drinks: ['Getränke', '🥤', '#7cc3e8'], coffee: ['Kaffee', '☕', '#c9a27e'],
  cigarettes: ['Zigaretten', '🚬', '#b8b2a7'], regional: ['Regional', '🥚', '#a8d672'], tickets: ['Tickets', '🎫', '#c7a6ee'],
  condoms: ['Kondome', '💗', '#f29cc4'], other: ['Sonstiges', '📦', '#c3ccd1'],
};
const PAY = { cash: 'Bargeld', card: 'Karte', app: 'App' };
const STATUS = { pending: 'Offen', approved: 'Freigegeben', rejected: 'Abgelehnt', removed: 'Entfernt' };
const REJECT_REASONS = [
  'Kein Automat auf dem Foto erkennbar',
  'Foto unbrauchbar (zu dunkel, unscharf)',
  'Automat ist schon eingetragen',
  'Standort passt nicht zum Foto',
  'Spam oder unangemessener Inhalt',
];
const PAGE = 50;

const $ = s => document.querySelector(s);
const el = (tag, attrs = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') n.className = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat()) if (c != null) n.append(c);
  return n;
};

const state = { view: 'pending', items: [], selected: null, map: null, done: false };

async function api(path, opts = {}) {
  const r = await fetch('/api/admin' + path, {
    ...opts,
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'find-o-mat', ...(opts.headers || {}) },
    credentials: 'same-origin',
  });
  const body = await r.json().catch(() => ({}));
  if (r.status === 401 && path !== '/login') { showLogin(); throw new Error(body.error || 'Bitte anmelden.'); }
  if (!r.ok) throw new Error(body.error || 'Anfrage fehlgeschlagen.');
  return body;
}

let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, 3200);
}

const fmtDate = iso => iso ? new Date(iso).toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short' }) : '–';
const catLabel = c => (CATS[c] || CATS.other)[0];
const titleOf = m => m.name || `${catLabel(m.category)}-Automat`;

// ---------- Anmeldung ----------
function showLogin() {
  $('#appView').hidden = true; $('#loginView').hidden = false;
  $('#loginEmail').focus();
}
$('#loginForm').addEventListener('submit', async e => {
  e.preventDefault();
  const err = $('#loginError'); err.hidden = true;
  const btn = e.target.querySelector('button'); btn.disabled = true;
  try {
    const me = await api('/login', { method: 'POST', body: JSON.stringify({ email: $('#loginEmail').value, password: $('#loginPassword').value }) });
    $('#loginPassword').value = '';
    startApp(me);
  } catch (e2) { err.textContent = e2.message; err.hidden = false; }
  btn.disabled = false;
});
$('#logoutBtn').addEventListener('click', async () => {
  await api('/logout', { method: 'POST' }).catch(() => {});
  showLogin();
});

function startApp(me) {
  $('#whoEmail').textContent = me.email;
  $('#loginView').hidden = true; $('#appView').hidden = false;
  const fromHash = location.hash.slice(1);
  setView(['pending', 'reported', 'approved', 'rejected'].includes(fromHash) ? fromHash : 'pending');
}

// ---------- Reiter & Zähler ----------
async function refreshCounts() {
  try {
    const s = await api('/stats');
    for (const [k, v] of Object.entries(s)) {
      const b = document.querySelector(`[data-count="${k}"]`);
      if (b) b.textContent = (k === 'pending' || k === 'reported') && !v ? '' : String(v);
    }
    document.title = s.pending ? `(${s.pending}) Find-O-Mat Prüfung` : 'Find-O-Mat Prüfung';
  } catch { /* still */ }
}
$('#tabs').addEventListener('click', e => {
  const b = e.target.closest('[data-view]');
  if (b) setView(b.dataset.view);
});
function setView(view) {
  state.view = view;
  history.replaceState(null, '', '#' + view);
  for (const b of document.querySelectorAll('#tabs [data-view]')) b.setAttribute('aria-current', String(b.dataset.view === view));
  state.selected = null;
  loadQueue();
}

// ---------- Warteschlange ----------
async function loadQueue(append = false) {
  refreshCounts();
  const q = $('#queue');
  if (!append) { state.items = []; state.done = false; q.replaceChildren(el('div', { class: 'q-empty' }, 'Lade …')); }
  try {
    const rows = await api(`/machines?view=${state.view}&limit=${PAGE}&offset=${state.items.length}`);
    state.items.push(...rows);
    state.done = rows.length < PAGE;
  } catch (e) { q.replaceChildren(el('div', { class: 'q-empty' }, e.message)); return; }
  renderQueue();
  if (!append) {
    if (state.items.length && matchMedia('(min-width: 861px)').matches) select(state.items[0].id);
    else if (!state.items.length) showPlaceholder();
  }
}

function renderQueue() {
  const q = $('#queue');
  if (!state.items.length) {
    const msg = { pending: 'Keine offenen Vorschläge. Alles geprüft!', reported: 'Keine gemeldeten Automaten.',
      approved: 'Noch nichts freigegeben.', rejected: 'Nichts abgelehnt.' }[state.view];
    q.replaceChildren(el('div', { class: 'q-empty' }, msg));
    return;
  }
  q.replaceChildren(...state.items.map(m => {
    const [, icon] = CATS[m.category] || CATS.other;
    return el('button', { class: 'q-item', type: 'button', 'data-id': m.id, 'aria-current': String(m.id === state.selected), onclick: () => select(m.id) },
      m.hasPhoto
        ? el('img', { class: 'q-thumb', src: `/api/admin/machines/${m.id}/photo?size=thumb`, alt: '', loading: 'lazy' })
        : el('span', { class: 'q-thumb' }, icon),
      el('span', { class: 'q-txt' },
        el('span', { class: 'q-title' }, titleOf(m)),
        el('span', { class: 'q-meta' }, `${catLabel(m.category)} · ${fmtDate(state.view === 'pending' ? m.createdAt : m.reviewedAt || m.createdAt)}`),
        m.gone > 0 && m.status === 'approved' ? el('span', { class: 'q-flag' }, `${m.gone}× als fehlend gemeldet`) : null));
  }), state.done ? '' : el('button', { class: 'btn block q-more', type: 'button', onclick: () => loadQueue(true) }, 'Mehr laden'));
}

function showPlaceholder(text = 'Wähle links einen Eintrag aus.') {
  $('#detail').replaceChildren(el('div', { class: 'placeholder' }, el('p', {}, text)));
  document.querySelector('.work').classList.remove('show-detail');
}

// ---------- Prüfansicht ----------
async function select(id) {
  state.selected = id;
  for (const b of document.querySelectorAll('.q-item')) b.setAttribute('aria-current', String(b.dataset.id === id));
  document.querySelector('.work').classList.add('show-detail');
  let m;
  try { m = await api(`/machines/${id}`); } catch (e) { showPlaceholder(e.message); return; }
  if (state.selected !== id) return;
  renderDetail(m);
}

function renderDetail(m) {
  const catSel = el('select', { id: 'eCategory' }, Object.entries(CATS).map(([k, [label]]) =>
    el('option', { value: k, selected: k === m.category }, label)));
  const input = (id, value, max) => el('input', { id, value: value || '', maxlength: max });
  const pays = Object.entries(PAY).map(([k, label]) =>
    el('label', {}, el('input', { type: 'checkbox', name: 'ePay', value: k, checked: m.payment.includes(k) }), label));
  const form = el('div', { class: 'r-form' },
    el('label', { class: 'field' }, el('span', {}, 'Kategorie'), catSel),
    el('label', { class: 'field' }, el('span', {}, 'Bezeichnung'), input('eName', m.name, 80)),
    el('label', { class: 'field wide' }, el('span', {}, 'Angebot'), input('eProducts', m.products, 200)),
    el('label', { class: 'field wide' }, el('span', {}, 'Hinweis'), input('eNote', m.note, 300)),
    el('div', { class: 'field wide' }, el('span', {}, 'Bezahlung & Ort'),
      el('div', { class: 'checks' }, pays,
        el('label', {}, el('input', { type: 'checkbox', id: 'eIndoor', checked: m.indoor }), 'drinnen'))),
  );

  const fields = () => ({
    category: $('#eCategory').value,
    name: $('#eName').value, products: $('#eProducts').value, note: $('#eNote').value,
    payment: [...document.querySelectorAll('[name=ePay]:checked')].map(i => i.value),
    indoor: $('#eIndoor').checked,
  });

  const photo = m.hasPhoto
    ? el('a', { href: `/api/admin/machines/${m.id}/photo`, target: '_blank', rel: 'noopener', title: 'Foto in voller Größe öffnen' },
        el('img', { src: `/api/admin/machines/${m.id}/photo`, alt: 'Belegfoto des Vorschlags' }))
    : el('p', {}, m.status === 'pending' ? 'Kein Foto vorhanden.' : 'Foto wurde nach der Entscheidung gelöscht oder nie hochgeladen.');

  const dupes = m.nearby.filter(n => n.category === m.category || n.status === 'approved');
  const warn = dupes.length ? el('div', { class: 'warn' },
    el('b', {}, `Mögliche Dublette: ${dupes.length} Eintrag${dupes.length > 1 ? 'e' : ''} im Umkreis von 60 m`),
    el('ul', {}, dupes.map(n => el('li', {}, `${titleOf(n)} (${catLabel(n.category)}, ${STATUS[n.status]})`)))) : null;

  const sub = m.submitter;
  const info = el('div', { class: 'info' },
    el('span', {}, 'Eingereicht ', el('b', {}, fmtDate(m.createdAt))),
    m.reviewedAt ? el('span', {}, 'Entschieden ', el('b', {}, fmtDate(m.reviewedAt)), m.reviewedBy ? ` von ${m.reviewedBy}` : '') : null,
    sub ? el('span', {}, 'Gleiches Gerät: ', el('b', {}, `${sub.total} Vorschläge`), ` (${sub.approved} freigegeben, ${sub.rejected} abgelehnt)`) : null,
    m.status === 'approved' ? el('span', {}, 'Bestätigt ', el('b', {}, `${m.works}×`), ' · fehlend gemeldet ', el('b', {}, `${m.gone}×`)) : null,
    m.reviewNote ? el('span', {}, 'Notiz: ', el('b', {}, m.reviewNote)) : null,
    el('a', { href: `https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${m.lat},${m.lng}`, target: '_blank', rel: 'noopener' }, 'Street View öffnen'),
  );

  const act = (action, extra = {}) => decide(m, action, { fields: fields(), ...extra });
  const reason = el('select', { id: 'eReason' }, el('option', { value: '' }, 'Grund wählen …'), REJECT_REASONS.map(r => el('option', {}, r)));
  const actions = el('div', { class: 'r-actions' });
  if (m.status === 'pending') {
    actions.append(
      el('label', { class: 'field' }, el('span', {}, 'Ablehnungsgrund'), reason),
      el('button', { class: 'btn danger', type: 'button', onclick: () => {
        if (!reason.value) { toast('Bitte einen Ablehnungsgrund wählen.'); reason.focus(); return; }
        act('reject', { note: reason.value });
      } }, 'Ablehnen'),
      el('span', { class: 'spacer' }),
      el('button', { class: 'btn primary', type: 'button', onclick: () => act('approve') }, 'Freigeben'));
  } else if (m.status === 'approved') {
    actions.append(
      el('button', { class: 'btn danger', type: 'button', onclick: () => act('remove', { note: 'Vom Admin entfernt' }) }, 'Von der Karte entfernen'),
      m.gone > 0 ? el('button', { class: 'btn', type: 'button', onclick: () => act('reset_reports') }, 'Meldungen zurücksetzen') : null,
      el('span', { class: 'spacer' }),
      el('button', { class: 'btn primary', type: 'button', onclick: () => act('save') }, 'Änderungen speichern'));
  } else {
    actions.append(el('span', { class: 'spacer' }),
      el('button', { class: 'btn primary', type: 'button', onclick: () => act('approve') }, 'Doch freigeben'));
  }

  const mapBox = el('div', { class: 'r-map' });
  $('#detail').replaceChildren(el('div', { class: 'review' },
    el('div', { class: 'r-head' },
      el('button', { class: 'btn small back', type: 'button', onclick: () => document.querySelector('.work').classList.remove('show-detail') }, '← Liste'),
      el('h2', {}, titleOf(m)),
      el('span', { class: 'status ' + m.status }, STATUS[m.status])),
    el('div', { class: 'r-media' }, el('div', { class: 'r-photo' }, photo), mapBox),
    warn, info, form, actions));

  // Karte: Vorschlag (gelb) und Einträge in der Nähe
  if (state.map) state.map.remove();
  const map = state.map = L.map(mapBox, { zoomControl: true, attributionControl: true }).setView([m.lat, m.lng], 18);
  const tl = window.FOM_CONFIG?.tiles || { url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png', maxZoom: 19, attribution: '© OpenStreetMap' };
  L.tileLayer(tl.url, { maxZoom: tl.maxZoom || 19, tileSize: tl.tileSize || 256, zoomOffset: tl.zoomOffset || 0,
    crossOrigin: tl.crossOrigin || false, attribution: tl.attribution }).addTo(map);
  for (const n of m.nearby) {
    L.circleMarker([n.lat, n.lng], { radius: 7, color: '#1d2a33', weight: 2, fillColor: n.status === 'approved' ? '#c3ccd1' : '#7cc3e8', fillOpacity: 1 })
      // Als Text-Element übergeben: Leaflet würde einen String als HTML einsetzen (Name kommt vom Nutzer)
      .bindTooltip(el('span', {}, `${titleOf(n)} · ${STATUS[n.status]}`)).addTo(map);
  }
  L.circleMarker([m.lat, m.lng], { radius: 10, color: '#1d2a33', weight: 3, fillColor: '#f2b705', fillOpacity: 1 })
    .bindTooltip('Dieser Eintrag').addTo(map);
  L.circle([m.lat, m.lng], { radius: 60, color: '#f2b705', weight: 1, fill: false, dashArray: '4 4' }).addTo(map);
  setTimeout(() => map.invalidateSize(), 50);
}

async function decide(m, action, body) {
  const btns = document.querySelectorAll('.r-actions button');
  btns.forEach(b => { b.disabled = true; });
  try {
    await api(`/machines/${m.id}`, { method: 'PATCH', body: JSON.stringify({ action, ...body }) });
    toast({ approve: 'Freigegeben. Der Automat ist jetzt auf der Karte.', reject: 'Abgelehnt. Das Foto wurde gelöscht.',
      remove: 'Von der Karte entfernt.', save: 'Gespeichert.', reset_reports: 'Meldungen zurückgesetzt.' }[action] || 'Erledigt.');
    if (action === 'save' || action === 'reset_reports') {
      if (state.view === 'reported' && action === 'reset_reports') return advance(m.id);
      return select(m.id);
    }
    advance(m.id);
  } catch (e) {
    toast(e.message);
    btns.forEach(b => { b.disabled = false; });
  }
}

// Erledigten Eintrag aus der Liste nehmen und direkt den nächsten öffnen
function advance(id) {
  const i = state.items.findIndex(x => x.id === id);
  if (i >= 0) state.items.splice(i, 1);
  renderQueue();
  refreshCounts();
  const next = state.items[i] || state.items[i - 1];
  if (next) select(next.id);
  else { state.selected = null; showPlaceholder(state.view === 'pending' ? 'Alles geprüft. Gute Arbeit!' : 'Keine weiteren Einträge.'); }
}

window.addEventListener('hashchange', () => {
  const v = location.hash.slice(1);
  if (!$('#appView').hidden && v !== state.view && ['pending', 'reported', 'approved', 'rejected'].includes(v)) setView(v);
});

// Neue Vorschläge regelmäßig zählen
setInterval(() => { if (!$('#appView').hidden) refreshCounts(); }, 60000);

// ---------- Start ----------
api('/me').then(startApp).catch(() => showLogin());
