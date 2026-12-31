// Heldekkende varselkart fra flere værmodeller, laget av oss fra de åpne modellfilene (GRIB2, src/grib.js).
// Kartene lagres som små rutenett over Norden i R2 (bøtta til wx, under grid/), og siden farger dem selv med de samme
// fargene som varselkartet fra karttjenesten (src/fields.js i wx). Ingenting går gjennom kvoten for punktvarslene, og
// ingenting skrives i databasen utenom en liten tilstand per modell.
//
// Hvilke modeller og filer, står bare i databasen (fc_kv «grid:sources»), ikke i repoet:
//   [{ id, label, credit, credit_url, runs: [0, 12], delay_h, steps: { to, every }, url, index?, fields: {
//      u, v, gust, temp, cloud, precip: { d, c, n, param?, mul?, add?, accum? } } }]
// - url: adressen til filen for ett steg, med {ymd} {hh} {step} {step3} og utsnittet {w} {s} {e} {n}.
// - index: adressen til innholdslista (JSON-linjer med param, _offset og _length), når filen hentes i biter.
// - d/c/n: disiplin, kategori og nummer for meldingen i GRIB2. mul/add regner om til visningsenheten.
//   accum: summert siden start (nedbør), så timeverdien er forskjellen fra forrige steg delt på timene imellom.
//   surface: typen flate når samme felt finnes på flere (1 bakken, 103 høyde over bakken, 10 hele atmosfæren).

import { readGrib } from './grib.js';

export const BOX = { n: 72, s: 54, w: 0, e: 35, d: 0.25 };
export const NI = Math.round((BOX.e - BOX.w) / BOX.d) + 1;
export const NJ = Math.round((BOX.n - BOX.s) / BOX.d) + 1;
// Feltene ut (samme id-er som lagene i varselkartet) og hvordan de pakkes i én byte: verdi = offset + q * scale, 255 mangler
export const FIELDS = [
  { id: 'vind', offset: 0, scale: 0.2 },
  { id: 'kast', offset: 0, scale: 0.2 },
  { id: 'temp', offset: -50, scale: 0.5 },
  { id: 'sky', offset: 0, scale: 0.5 },
  { id: 'nedbor', offset: 0, scale: 0.05 },
  // Hvor vinden kommer fra (0–358°, 2° per trinn), fra samme komponenter og time som vindstyrken. Sist, så filer
  // laget før feltet kom, leses som før (siden finner feltene etter id i manifestet).
  { id: 'retning', offset: 0, scale: 2 },
];
const PREFIX = 'grid/';
const MAX_STEPS = 3; // per modell og kjøring av jobben
const ID = /^[a-z0-9-]{1,30}$/;
const https = (u) => typeof u === 'string' && /^https:\/\/[a-z0-9.-]+\//i.test(u);
const spec = (x) => x && [x.d, x.c, x.n].every(Number.isInteger);

/** Gyldige kilder fra oppsettet, eller []. */
export function validSources(list) {
  if (!Array.isArray(list)) return [];
  return list.filter((s) => s && ID.test(s.id) && typeof s.label === 'string' && https(s.url) && (!s.index || https(s.index))
    && Array.isArray(s.runs) && s.runs.length && s.runs.every((h) => Number.isInteger(h) && h >= 0 && h < 24)
    && s.steps && Number.isInteger(s.steps.to) && Number.isInteger(s.steps.every) && s.steps.every > 0 && s.fields
    && Object.values(s.fields).every(spec));
}

const pad = (n, w = 2) => String(n).padStart(w, '0');
/** Siste kjøring som skal være klar (ÅÅÅÅ-MM-DDTHH, UTC). */
export function latestRun(src, now) {
  const t = now - (Number(src.delay_h) || 6) * 3600e3, d = new Date(t);
  const hs = [...src.runs].sort((a, b) => b - a);
  for (let back = 0; back < 3; back++) {
    const day = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - back));
    for (const h of hs) {
      const ms = day.getTime() + h * 3600e3;
      if (ms <= t) return new Date(ms).toISOString().slice(0, 13);
    }
  }
  return null;
}
export const stepsOf = (src) => { const out = []; for (let s = 0; s <= src.steps.to; s += src.steps.every) out.push(s); return out; };

/** Adressen med verdiene satt inn. */
export function fill(tpl, run, step) {
  const ymd = run.slice(0, 10).replaceAll('-', ''), hh = run.slice(11, 13);
  return tpl.replaceAll('{ymd}', ymd).replaceAll('{hh}', hh).replaceAll('{step3}', pad(step, 3)).replaceAll('{step}', String(step))
    .replaceAll('{w}', String(BOX.w)).replaceAll('{s}', String(BOX.s)).replaceAll('{e}', String(BOX.e)).replaceAll('{n}', String(BOX.n));
}

/** Klipper ut Norden (nærmeste rute) fra en melding: Float32Array NJ×NI, rad 0 i nord. */
export function crop(msg) {
  const g = msg.grid, out = new Float32Array(NI * NJ).fill(NaN);
  const southFirst = !!(g.scan & 64);
  for (let j = 0; j < NJ; j++) {
    const lat = BOX.n - j * BOX.d;
    const row = Math.round(southFirst ? (lat - g.la1) / g.dj : (g.la1 - lat) / g.dj);
    if (row < 0 || row >= g.nj) continue;
    for (let i = 0; i < NI; i++) {
      const lon = BOX.w + i * BOX.d;
      const col = Math.round((((lon - g.lo1) % 360) + 360) % 360 / g.di);
      if (col >= g.ni) continue;
      out[j * NI + i] = msg.values[row * g.ni + col];
    }
  }
  return out;
}

const pick = (msgs, f) => msgs.find((m) => m.discipline === f.d && m.category === f.c && m.number === f.n && (f.surface == null || m.surface === f.surface));
const conv = (a, f) => { const m = f.mul ?? 1, k = f.add ?? 0; return a.map((v) => v * m + k); };

/** Henter meldingene for ett steg: hele filen, eller bitene i innholdslista. null når steget ikke finnes ennå. */
async function fetchStep(src, run, step, fetcher) {
  const url = fill(src.url, run, step), opt = { signal: AbortSignal.timeout(30e3) };
  if (!src.index) {
    const r = await fetcher(url, opt);
    if (r.status === 404) return null;
    if (!r.ok) throw new Error(`status ${r.status}`);
    return readGrib(new Uint8Array(await r.arrayBuffer()));
  }
  const ir = await fetcher(fill(src.index, run, step), opt);
  if (ir.status === 404) return null;
  if (!ir.ok) throw new Error(`status ${ir.status}`);
  const want = new Set(Object.values(src.fields).map((f) => f.param).filter(Boolean));
  const parts = (await ir.text()).split('\n').map((l) => { try { return JSON.parse(l); } catch { return null; } })
    .filter((x) => x && want.has(x.param) && Number.isFinite(x._offset) && Number.isFinite(x._length));
  const msgs = [];
  for (const p of parts) {
    const r = await fetcher(url, { ...opt, headers: { Range: `bytes=${p._offset}-${p._offset + p._length - 1}` } });
    if (!r.ok) throw new Error(`status ${r.status}`);
    msgs.push(...readGrib(new Uint8Array(await r.arrayBuffer())));
  }
  return msgs;
}

/** Pakker feltene for ett steg i én fil: FIELDS etter hverandre, NJ×NI byte hver. */
export function pack(values) {
  const out = new Uint8Array(FIELDS.length * NI * NJ).fill(255);
  FIELDS.forEach((f, k) => {
    const a = values[f.id];
    if (!a) return;
    for (let x = 0; x < a.length; x++) {
      const v = a[x];
      if (Number.isFinite(v)) out[k * NI * NJ + x] = Math.max(0, Math.min(254, Math.round((v - f.offset) / f.scale)));
    }
  });
  return out;
}

/** Regner ut feltene for ett steg fra meldingene. prevAcc: nedbør summert til forrige steg (eller null). */
export function compute(src, msgs, step, prev) {
  const F = src.fields, got = {}, get = (f) => { const m = f && pick(msgs, f); return m ? conv(crop(m), f) : null; };
  const u = get(F.u), v = get(F.v);
  if (u && v) {
    got.vind = u.map((x, i) => Math.hypot(x, v[i]));
    // Retningen vinden kommer fra (meteorologisk), som 0–360. Uten vind er retningen udefinert og mangler (255).
    // Rutenettet er lengde/bredde, så komponentene følger øst og nord.
    got.retning = u.map((x, i) => (Math.hypot(x, v[i]) < 0.2 ? NaN : ((Math.atan2(-x, -v[i]) * 180) / Math.PI + 360) % 360));
  }
  // Kast er maks siden forrige steg og mangler ved start (bare nuller)
  if (F.gust) { const g = get(F.gust); got.kast = g && g.some((x) => x > 0) ? g : null; }
  if (F.temp) got.temp = get(F.temp);
  if (F.cloud) got.sky = get(F.cloud);
  let acc = null;
  if (F.precip) {
    const p = get(F.precip);
    if (p && F.precip.accum) {
      acc = p;
      if (prev && step > prev.step) got.nedbor = p.map((x, i) => Math.max(0, (x - prev.acc[i]) / (step - prev.step)));
    } else if (p) got.nedbor = p.map((x) => Math.max(0, x));
  }
  for (const k of Object.keys(got)) if (!got[k]) delete got[k];
  return { values: got, acc };
}

const kvGet = async (db, k) => { const r = await db.prepare('SELECT v FROM fc_kv WHERE k = ?1').bind(k).first(); try { return r ? JSON.parse(r.v) : null; } catch { return null; } };
const kvSet = (db, k, v) => db.prepare('INSERT INTO fc_kv (k, v) VALUES (?1, ?2) ON CONFLICT(k) DO UPDATE SET v = ?2').bind(k, JSON.stringify(v)).run();

/** Manifestet for en ferdig kjøring. */
export function manifest(src, run, steps) {
  return {
    id: src.id, label: src.label, credit: src.credit || src.label, credit_url: https(src.credit_url) ? src.credit_url : null,
    run: `${run}:00:00Z`, grid: { n: BOX.n, w: BOX.w, d: BOX.d, ni: NI, nj: NJ }, fields: FIELDS,
    have: Object.keys({ ...(src.fields.u && src.fields.v ? { vind: 1, retning: 1 } : {}), ...(src.fields.gust ? { kast: 1 } : {}), ...(src.fields.temp ? { temp: 1 } : {}),
      ...(src.fields.cloud ? { sky: 1 } : {}), ...(src.fields.precip ? { nedbor: 1 } : {}) }),
    steps: steps.map((s) => ({ step: s, valid: new Date(Date.parse(`${run}:00:00Z`) + s * 3600e3).toISOString().replace('.000Z', 'Z') })),
  };
}

/**
 * Jobben: for hver modell, ta de neste stegene i siste kjøring (høyst MAX_STEPS hver gang). Når alle er laget,
 * byttes manifestet (grid/<id>/latest.json) og lista (grid/index.json), og forrige kjøring slettes.
 */
export async function gridJob(env, { now = Date.now(), fetcher = fetch } = {}) {
  const bucket = env.GRID, db = env.FC_DB;
  if (!bucket) return { skipped: 'ingen bøtte' };
  const sources = validSources(await kvGet(db, 'grid:sources'));
  if (!sources.length) return { skipped: 'ingen kilder' };
  const state = (await kvGet(db, 'grid:state')) || {}, out = {};
  let changed = false, fresh = false;
  for (const src of sources) {
    const run = latestRun(src, now), st = state[src.id] && state[src.id].run === run ? state[src.id] : { run, done: [], live: state[src.id]?.live || null };
    if (!run || st.live === run) { out[src.id] = 'klar'; state[src.id] = st; continue; }
    const steps = stepsOf(src), todo = steps.filter((s) => !st.done.includes(s)).slice(0, MAX_STEPS);
    let made = 0;
    try {
      for (const step of todo) {
        const msgs = await fetchStep(src, run, step, fetcher);
        if (!msgs) break;
        const prevStep = st.done.length ? Math.max(...st.done) : null;
        let prev = null;
        if (src.fields.precip?.accum && prevStep != null) {
          const o = await bucket.get(`${PREFIX}${src.id}/${run}/acc-${prevStep}.f32`);
          if (o) prev = { step: prevStep, acc: new Float32Array(await o.arrayBuffer()) };
        }
        const { values, acc } = compute(src, msgs, step, prev);
        await bucket.put(`${PREFIX}${src.id}/${run}/${step}.bin`, pack(values), { httpMetadata: { contentType: 'application/octet-stream' } });
        if (acc) await bucket.put(`${PREFIX}${src.id}/${run}/acc-${step}.f32`, acc);
        if (prev) await bucket.delete(`${PREFIX}${src.id}/${run}/acc-${prevStep}.f32`);
        st.done.push(step); made++; changed = true;
      }
    } catch {
      out[src.id] = 'feil';
    }
    if (st.done.length === steps.length) {
      await bucket.put(`${PREFIX}${src.id}/latest.json`, JSON.stringify(manifest(src, run, steps)), { httpMetadata: { contentType: 'application/json' } });
      // Forrige kjøring ut
      let cursor;
      do {
        const page = await bucket.list({ prefix: `${PREFIX}${src.id}/`, cursor });
        const old = page.objects.map((o) => o.key).filter((k) => !k.startsWith(`${PREFIX}${src.id}/${run}/`) && !k.endsWith('/latest.json'));
        if (old.length) await bucket.delete(old);
        cursor = page.truncated ? page.cursor : null;
      } while (cursor);
      await bucket.delete(`${PREFIX}${src.id}/${run}/acc-${Math.max(...st.done)}.f32`);
      st.live = run; changed = true; fresh = true;
    }
    state[src.id] = st;
    out[src.id] ??= st.live === run ? 'ny' : `${st.done.length}/${steps.length}${made ? '' : ' venter'}`;
  }
  if (changed) await kvSet(db, 'grid:state', state);
  if (fresh) {
    // Lista som wx leser: bare modellene med en ferdig kjøring
    const list = [];
    for (const src of sources) {
      const o = await bucket.get(`${PREFIX}${src.id}/latest.json`);
      if (o) list.push(await o.json());
    }
    await bucket.put(`${PREFIX}index.json`, JSON.stringify({ models: list }), { httpMetadata: { contentType: 'application/json' } });
  }
  return out;
}
