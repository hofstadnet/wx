// Værmodellene slik siden viser dem: navn, farge (plass i lista) og kreditering, fra GET /api/v1/models. Hvilke
// modeller det er, står bare i databasen til varselmodulen, aldri i koden her.

import { get } from './lib.js';

// Vår egen modell (fc/src/blend.js) er alltid med og har egen farge
export const BLEND = 'samlet';
const EMPTY = { models: [], credit: null, credit_url: null, thermal_default: null };
let info = EMPTY;
let loading = null;

/** Henter modellene én gang. Feiler kallet, er lista tom, og id-ene vises som de er. */
export function loadModels() {
  loading ||= get('/api/v1/models').then((r) => { info = normalize(r); return info; }).catch(() => { loading = null; return info; });
  return loading;
}

export function normalize(r) {
  const list = Array.isArray(r?.models) ? r.models.filter((m) => m && typeof m.id === 'string') : [];
  return {
    models: list.map((m, i) => ({ id: m.id, label: typeof m.label === 'string' ? m.label : m.id, color: Number.isInteger(m.color) ? m.color : i, thermal: !!m.thermal })),
    credit: typeof r?.credit === 'string' ? r.credit : null,
    credit_url: typeof r?.credit_url === 'string' && /^https:\/\//.test(r.credit_url) ? r.credit_url : null,
    thermal_default: typeof r?.thermal_default === 'string' ? r.thermal_default : null,
  };
}

/** For testene: setter lista direkte. */
export function setModelInfo(r) { info = normalize(r); loading = Promise.resolve(info); }
export const modelInfo = () => info;

export const modelLabel = (id) => (id === BLEND ? 'Samlet' : info.models.find((m) => m.id === id)?.label || id);
/** Klassen for fargen: fc-0 … fc-5 etter plassen i lista, fc-own for vår egen modell, fc-x for ukjente. */
export function modelClass(id) {
  if (id === BLEND) return 'fc-own';
  const m = info.models.find((x) => x.id === id);
  return m ? `fc-${m.color % 6}` : 'fc-x';
}
/** Modellene med trykkflater (termikk og sounding): { id: label }. */
export const thermalModels = () => Object.fromEntries(info.models.filter((m) => m.thermal).map((m) => [m.id, m.label]));

/** Krediteringen som avsnitt: «<prefix> <lenke> <suffix>», uten lenke når adressen mangler. */
export function creditNode(el, cls, prefix, suffix) {
  const p = el('p', cls, prefix);
  if (info.credit) {
    if (info.credit_url) {
      const a = el('a', null, info.credit);
      a.href = info.credit_url; a.rel = 'noopener noreferrer'; a.target = '_blank';
      p.append(a);
    } else p.append(info.credit);
  } else p.append('leverandøren av værmodellene');
  p.append(suffix);
  return p;
}
