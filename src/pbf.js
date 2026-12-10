'use strict';
// Minimaler Leser für OpenStreetMap-PBF-Dateien (Format: https://wiki.openstreetmap.org/wiki/PBF_Format).
// Liest die Datei als Datenstrom, also schon während des Downloads, und liefert nur Knoten (nodes) mit einem
// bestimmten Tag, z. B. amenity=vending_machine. Datenblöcke, in denen der gesuchte Wert gar nicht vorkommt,
// werden nach dem Entpacken sofort übersprungen. So bleibt selbst ganz Deutschland schnell und sparsam:
// es wird nichts auf die Festplatte geschrieben und immer nur ein Block (wenige MB) im Speicher gehalten.
const zlib = require('zlib');
const { promisify } = require('util');

const inflate = promisify(zlib.inflate);
const MAX_HEADER = 64 * 1024;          // laut Format höchstens 64 KB
const MAX_BLOB = 32 * 1024 * 1024;     // laut Format höchstens 32 MB
const SUPPORTED = new Set(['OsmSchema-V0.6', 'DenseNodes']);

// ---------- Protobuf lesen (nur was das Format braucht) ----------
class Reader {
  constructor(buf, pos = 0, end = buf.length) { this.buf = buf; this.pos = pos; this.end = end; }
  more() { return this.pos < this.end; }
  varint() {
    let v = 0, mul = 1, b;
    do {
      if (this.pos >= this.end) throw new Error('PBF: Zahl abgeschnitten');
      b = this.buf[this.pos++];
      v += (b & 0x7f) * mul;
      mul *= 128;
    } while (b & 0x80);
    return v; // genau bis 2^53, reicht für OSM-IDs und Koordinaten
  }
  int64() { const v = this.varint(); return v >= 2 ** 63 ? v - 2 ** 64 : v; }
  sint() { const v = this.varint(); return v % 2 === 0 ? v / 2 : -(v + 1) / 2; }
  key() { const k = this.varint(); return [Math.floor(k / 8), k % 8]; }
  sub() {
    const len = this.varint();
    if (this.pos + len > this.end) throw new Error('PBF: Feld abgeschnitten');
    const r = new Reader(this.buf, this.pos, this.pos + len);
    this.pos += len;
    return r;
  }
  string() { const r = this.sub(); return r.buf.toString('utf8', r.pos, r.end); }
  packed(read) { const r = this.sub(); const out = []; while (r.more()) out.push(read.call(r)); return out; }
  skip(wire) {
    if (wire === 0) this.varint();
    else if (wire === 1) this.pos += 8;
    else if (wire === 2) { const len = this.varint(); this.pos += len; } // erst Länge lesen, dann springen
    else if (wire === 5) this.pos += 4;
    else throw new Error('PBF: unbekannter Feldtyp ' + wire);
    if (this.pos > this.end) throw new Error('PBF: Feld abgeschnitten');
  }
}
const { varint, sint } = Reader.prototype;

// ---------- Dateiblöcke ----------
function blobHeader(buf) {
  const r = new Reader(buf);
  let type = '', size = -1;
  while (r.more()) {
    const [f, w] = r.key();
    if (f === 1 && w === 2) type = r.string();
    else if (f === 3 && w === 0) size = r.varint();
    else r.skip(w);
  }
  if (!type || size < 0 || size > MAX_BLOB) throw new Error('PBF: ungültiger Blockkopf');
  return { type, size };
}

async function blobData(buf) {
  const r = new Reader(buf);
  while (r.more()) {
    const [f, w] = r.key();
    if (f === 1 && w === 2) { const s = r.sub(); return s.buf.subarray(s.pos, s.end); }      // unkomprimiert
    if (f === 3 && w === 2) { const s = r.sub(); return inflate(s.buf.subarray(s.pos, s.end)); } // zlib
    if (f >= 4 && f <= 7) throw new Error('PBF: Kompressionsart nicht unterstützt');
    r.skip(w);
  }
  throw new Error('PBF: leerer Block');
}

function checkHeader(raw) {
  const r = new Reader(raw);
  while (r.more()) {
    const [f, w] = r.key();
    if (f === 4 && w === 2) {
      const feature = r.string();
      if (!SUPPORTED.has(feature)) throw new Error('PBF: Datei braucht nicht unterstützte Funktion ' + feature);
    } else r.skip(w);
  }
}

// ---------- Ein Datenblock: Knoten mit key=value herausholen ----------
function* nodesInBlock(raw, key, value) {
  const r = new Reader(raw);
  let strings = null, gran = 100, latOff = 0, lonOff = 0;
  const groups = [];
  while (r.more()) {
    const [f, w] = r.key();
    if (f === 1 && w === 2) {
      const st = r.sub();
      strings = [];
      while (st.more()) {
        const [g, gw] = st.key();
        if (g === 1 && gw === 2) { const s = st.sub(); strings.push([s.pos, s.end]); } else st.skip(gw);
      }
    } else if (f === 2 && w === 2) groups.push(r.sub());
    else if (f === 17 && w === 0) gran = r.varint();
    else if (f === 19 && w === 0) latOff = r.int64();
    else if (f === 20 && w === 0) lonOff = r.int64();
    else r.skip(w);
  }
  if (!strings) return;
  const str = i => raw.toString('utf8', strings[i][0], strings[i][1]);
  const indexOf = s => {
    const b = Buffer.from(s);
    return strings.findIndex(([a, e]) => e - a === b.length && raw.compare(b, 0, b.length, a, e) === 0);
  };
  const k = indexOf(key), v = indexOf(value);
  if (k < 0 || v < 0) return;
  // Koordinaten in Nanograd → Grad, auf 7 Nachkommastellen (wie in OSM gespeichert)
  const deg = (off, n) => Math.round((off + gran * n) / 100) / 1e7;
  const tagsOf = pairs => {
    const t = {};
    for (let i = 0; i < pairs.length; i += 2) t[str(pairs[i])] = str(pairs[i + 1]);
    return t;
  };

  for (const g of groups) {
    while (g.more()) {
      const [f, w] = g.key();
      if (f === 2 && w === 2) yield* dense(g.sub());
      else if (f === 1 && w === 2) { const n = single(g.sub()); if (n) yield n; }
      else g.skip(w); // Wege, Relationen: ohne eigene Koordinaten, werden nicht gebraucht
    }
  }

  function* dense(d) {
    let ids = [], lats = [], lons = [], kv = null;
    while (d.more()) {
      const [f, w] = d.key();
      if (f === 1 && w === 2) ids = d.packed(sint);
      else if (f === 8 && w === 2) lats = d.packed(sint);
      else if (f === 9 && w === 2) lons = d.packed(sint);
      else if (f === 10 && w === 2) kv = d.packed(varint);
      else d.skip(w);
    }
    if (!kv || lats.length !== ids.length || lons.length !== ids.length) return;
    let id = 0, lat = 0, lon = 0, j = 0;
    for (let i = 0; i < ids.length; i++) {
      id += ids[i]; lat += lats[i]; lon += lons[i];
      const start = j;
      let hit = false;
      while (j < kv.length && kv[j] !== 0) {
        if (kv[j] === k && kv[j + 1] === v) hit = true;
        j += 2;
      }
      if (hit) yield { id, lat: deg(latOff, lat), lng: deg(lonOff, lon), tags: tagsOf(kv.slice(start, j)) };
      j++; // Trenner 0 zwischen den Knoten
    }
  }

  function single(n) {
    let id = 0, lat = 0, lon = 0, keys = [], vals = [];
    while (n.more()) {
      const [f, w] = n.key();
      if (f === 1 && w === 0) id = n.sint();
      else if (f === 2 && w === 2) keys = n.packed(varint);
      else if (f === 3 && w === 2) vals = n.packed(varint);
      else if (f === 8 && w === 0) lat = n.sint();
      else if (f === 9 && w === 0) lon = n.sint();
      else n.skip(w);
    }
    if (!keys.some((x, i) => x === k && vals[i] === v)) return null;
    return { id, lat: deg(latOff, lat), lng: deg(lonOff, lon), tags: tagsOf(keys.flatMap((x, i) => [x, vals[i]])) };
  }
}

// ---------- Datenstrom in Blöcke zerlegen ----------
class Bytes {
  constructor() { this.parts = []; this.length = 0; }
  push(b) { if (b.length) { this.parts.push(b); this.length += b.length; } }
  read(n, consume) {
    const out = Buffer.allocUnsafe(n);
    let o = 0, i = 0;
    while (o < n) {
      const p = this.parts[i];
      const c = Math.min(p.length, n - o);
      p.copy(out, o, 0, c);
      o += c;
      if (!consume) { i++; continue; }
      if (c === p.length) this.parts.shift(); else this.parts[0] = p.subarray(c);
    }
    if (consume) this.length -= n;
    return out;
  }
}

// Liefert { id, lat, lng, tags } für jeden Knoten mit key=value. chunks: Datenstrom (z. B. fetch(...).body)
async function* nodesWithTag(chunks, key, value) {
  const q = new Bytes();
  const needle = Buffer.from(value);
  let head = null, sawHeader = false;
  for await (const chunk of chunks) {
    q.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength));
    for (;;) {
      if (!head) {
        if (q.length < 4) break;
        const len = q.read(4, false).readUInt32BE(0);
        if (len === 0 || len > MAX_HEADER) throw new Error('Keine gültige PBF-Datei (Blockkopf).');
        if (q.length < 4 + len) break;
        q.read(4, true);
        head = blobHeader(q.read(len, true));
      }
      if (q.length < head.size) break;
      const blob = q.read(head.size, true);
      const type = head.type;
      head = null;
      if (type === 'OSMHeader') {
        checkHeader(await blobData(blob));
        sawHeader = true;
      } else if (type === 'OSMData') {
        if (!sawHeader) throw new Error('Keine gültige PBF-Datei (Dateikopf fehlt).');
        const raw = await blobData(blob);
        if (raw.indexOf(needle) !== -1) yield* nodesInBlock(raw, key, value);
      }
    }
  }
  if (head || q.length) throw new Error('PBF-Datei unvollständig (Download abgebrochen?).');
  if (!sawHeader) throw new Error('Keine gültige PBF-Datei (leer).');
}

module.exports = { nodesWithTag };
