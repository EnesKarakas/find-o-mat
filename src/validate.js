'use strict';

const CATEGORIES = ['snacks', 'drinks', 'coffee', 'cigarettes', 'regional', 'tickets', 'condoms', 'other'];
const PAYMENTS = ['cash', 'card', 'app'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const clean = (s, max) => String(s ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

function toList(v) {
  if (Array.isArray(v)) return v;
  if (v == null || v === '') return [];
  return String(v).split(',');
}

// Prüft Felder eines Automaten. partial=true erlaubt fehlende Felder (für Admin-Bearbeitung).
function machineFields(b, { partial = false } = {}) {
  const out = {};
  const errors = [];
  if (!partial || b.lat !== undefined || b.lng !== undefined) {
    const lat = Number(b.lat), lng = Number(b.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) errors.push('Ungültiger Standort.');
    else { out.lat = Math.round(lat * 1e6) / 1e6; out.lng = Math.round(lng * 1e6) / 1e6; }
  }
  if (!partial || b.category !== undefined) {
    if (!CATEGORIES.includes(b.category)) errors.push('Bitte eine Kategorie wählen.');
    else out.category = b.category;
  }
  if (!partial || b.name !== undefined) out.name = clean(b.name, 80);
  if (!partial || b.products !== undefined) out.products = clean(b.products, 200);
  if (!partial || b.note !== undefined) out.note = clean(b.note, 300);
  if (!partial || b.payment !== undefined) out.payment = [...new Set(toList(b.payment).filter(p => PAYMENTS.includes(p)))];
  if (!partial || b.indoor !== undefined) out.indoor = b.indoor === true || b.indoor === 'true' || b.indoor === 'on';
  return { fields: out, error: errors[0] || null };
}

module.exports = { CATEGORIES, PAYMENTS, UUID, clean, machineFields };
