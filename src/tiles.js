'use strict';
// Anbieter der Kartenbilder (Kacheln), einstellbar über .env:
//
//   TILE_PROVIDER=osm        OpenStreetMap-Server (Standard; nur für wenig Verkehr erlaubt)
//   TILE_PROVIDER=maptiler   MapTiler (Schweiz), braucht TILE_API_KEY
//   TILE_PROVIDER=custom     eigener oder anderer Anbieter über TILE_URL usw.
//
// Daraus entstehen: die Einstellungen für die Karte im Browser (/config.js), die erlaubten
// Bild-Quellen in der Content-Security-Policy und der Abschnitt in der Datenschutzerklärung.

const OSM_DATA = '<a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">&copy; OpenStreetMap-Mitwirkende</a>';

const PRESETS = {
  osm: () => ({
    url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    attribution: OSM_DATA,
    maxZoom: 19,
    legal: {
      who: 'die OpenStreetMap Foundation',
      fromWho: 'der OpenStreetMap Foundation',
      address: 'St John’s Innovation Centre, Cowley Road, Cambridge, CB4 0WS, Vereinigtes Königreich',
      transfer: 'Für das Vereinigte Königreich besteht ein Angemessenheitsbeschluss der EU-Kommission.',
      privacyUrl: 'https://osmfoundation.org/wiki/Privacy_Policy',
    },
  }),

  // https://docs.maptiler.com/leaflet/raster-tiles-in-leaflet-js/ – 512er-Kacheln, wie dort empfohlen.
  // Kostenlose Konten: nur nicht-kommerziell und mit MapTiler-Logo (TILE_LOGO=false bei bezahlten Tarifen).
  maptiler: env => ({
    url: `https://api.maptiler.com/maps/${encodeURIComponent(env.TILE_STYLE || 'streets-v4')}/{z}/{x}/{y}.png?key=${encodeURIComponent(env.TILE_API_KEY || '')}`,
    // Wortlaut wie von MapTiler vorgegeben
    attribution: '<a href="https://www.maptiler.com/copyright/" target="_blank" rel="noopener">&copy; MapTiler</a> '
      + '<a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">&copy; OpenStreetMap contributors</a>',
    maxZoom: 20,
    tileSize: 512,
    zoomOffset: -1,
    crossOrigin: true,
    logo: env.TILE_LOGO === 'false' ? null
      : { href: 'https://www.maptiler.com/', src: 'https://api.maptiler.com/resources/logo.svg', alt: 'MapTiler' },
    legal: {
      who: 'die MapTiler AG',
      fromWho: 'der MapTiler AG',
      address: 'Zugerstrasse 22, 6314 Unterägeri, Schweiz',
      transfer: 'Für die Schweiz besteht ein Angemessenheitsbeschluss der EU-Kommission.',
      privacyUrl: 'https://www.maptiler.com/privacy-policy/',
    },
    errors: env.TILE_API_KEY ? [] : ['TILE_PROVIDER=maptiler braucht TILE_API_KEY (kostenlos unter cloud.maptiler.com).'],
  }),

  custom: env => ({
    url: env.TILE_URL || '',
    attribution: env.TILE_ATTRIBUTION || '',
    maxZoom: Number(env.TILE_MAX_ZOOM) || 19,
    tileSize: Number(env.TILE_SIZE) || 256,
    zoomOffset: Number(env.TILE_ZOOM_OFFSET) || 0,
    legal: {
      who: env.TILE_PROVIDER_NAME || null,
      fromWho: env.TILE_PROVIDER_NAME || null,
      address: env.TILE_PROVIDER_ADDRESS || null,
      transfer: env.TILE_PROVIDER_TRANSFER || '',
      privacyUrl: env.TILE_PRIVACY_URL || null,
    },
    errors: [
      !env.TILE_URL && 'TILE_PROVIDER=custom braucht TILE_URL (z. B. https://kacheln.example.de/{z}/{x}/{y}.png).',
      !env.TILE_ATTRIBUTION && 'TILE_PROVIDER=custom braucht TILE_ATTRIBUTION (Namensnennung, die der Anbieter verlangt).',
    ].filter(Boolean),
  }),
};

// Herkunft für die CSP aus der URL-Vorlage; {s} (Subdomains a, b, c) wird zu einem Platzhalter *.
function originsOf(template) {
  const host = template.match(/^https:\/\/([^/?#]+)/i)?.[1];
  if (!host) return null;
  if (host.includes('{s}')) return `https://*.${host.split('.').slice(1).join('.')}`;
  if (/[{}]/.test(host)) return null;
  return `https://${host}`;
}

function resolve(env = process.env) {
  const name = (env.TILE_PROVIDER || 'osm').trim().toLowerCase();
  const preset = PRESETS[name];
  const t = { provider: preset ? name : 'osm', errors: [], ...(preset || PRESETS.osm)(env) };
  if (!preset) t.errors.push(`Unbekannter TILE_PROVIDER "${name}". Möglich: ${Object.keys(PRESETS).join(', ')}.`);
  if (t.url) {
    const origin = originsOf(t.url);
    if (!origin) t.errors.push('TILE_URL muss mit https:// beginnen und eine feste Domain haben.');
    else if (!['{z}', '{x}', '{y}'].every(p => t.url.includes(p))) t.errors.push('TILE_URL braucht die Platzhalter {z}, {x} und {y}.');
    t.origins = origin ? [origin] : [];
  } else t.origins = [];
  return t;
}

// Was der Browser bekommt (ohne Rechtstexte)
function clientConfig(t = resolve()) {
  const { url, attribution, maxZoom, tileSize, zoomOffset, crossOrigin, logo } = t;
  return { url, attribution, maxZoom, tileSize: tileSize || 256, zoomOffset: zoomOffset || 0, crossOrigin: !!crossOrigin, logo: logo || null };
}

module.exports = { resolve, clientConfig };
