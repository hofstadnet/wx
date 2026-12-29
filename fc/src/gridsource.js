// Varselet fra en regional værmodell i ett punkt, fra et åpent arkiv over kjøringene (OPeNDAP, tekstsvar).
// Brukes av «dager som kan klaffe» (src/klaff.js): samme kilde og samme utregning for historikken og for de neste
// dagene, så mønsteret læres og brukes på like tall.
//
// Repoet er nøytralt overfor kildene: adressen, filnavnene, projeksjonen og krediteringen står i databasen
// (fc_kv «klaff:source», se SOURCE_FIELDS), ikke her. Uten den gjør jobben ingenting.
//
// Kjøringen kl. 12 UTC: time 21–27 er kl. 09–15 UTC dagen etter (ledetid 1), time 45–51 dagen etter der (ledetid 2).

/**
 * Feltene i kilden: base (adressen til arkivet, med mapper ÅÅÅÅ/MM/DD/), sfc og pl (filnavn, med {ymd} og {hh}),
 * legacy og legacy_before (eldre filnavn med alt i én fil, brukt for kjøringer før datoen), proj (Lambert:
 * lat0, lon0, radius, x0, y0, dx, nx, ny) og credit (krediteringen som vises).
 */
export const SOURCE_FIELDS = ['base', 'sfc', 'pl', 'proj', 'credit'];
export function validSource(src) {
  return !!src && SOURCE_FIELDS.every((k) => src[k]) && /^https:\/\/[a-z0-9.-]+\//i.test(src.base)
    && ['lat0', 'lon0', 'radius', 'x0', 'y0', 'dx', 'nx', 'ny'].every((k) => Number.isFinite(src.proj[k]));
}
const SFC = ['atmosphere_boundary_layer_thickness', 'air_temperature_2m', 'relative_humidity_2m', 'surface_air_pressure',
  'cloud_area_fraction', 'low_type_cloud_area_fraction', 'convective_cloud_area_fraction', 'wind_speed_of_gust',
  'wind_speed', 'precipitation_amount_acc'];
// Trykkflatene i filene: 50 … 500, 700, 800, 850, 925, 1000 hPa. Indeks 8–12 er 700–1000, 10 er 850.
const PL = [700, 800, 850, 925, 1000];

/** Ruta nærmest et punkt i Lambert-projeksjonen (én standardbredde), eller null utenfor området. */
export function gridIndex(proj, lat, lon) {
  const r = Math.PI / 180, P0 = proj.lat0 * r, L0 = proj.lon0 * r, N = Math.sin(P0);
  const F = (Math.cos(P0) * Math.tan(Math.PI / 4 + P0 / 2) ** N) / N, rho = (p) => (proj.radius * F) / Math.tan(Math.PI / 4 + p / 2) ** N;
  const p = lat * r, l = lon * r;
  const x = rho(p) * Math.sin(N * (l - L0)), y = rho(P0) - rho(p) * Math.cos(N * (l - L0));
  const i = Math.round((x - proj.x0) / proj.dx), j = Math.round((y - proj.y0) / proj.dx);
  return i >= 0 && j >= 0 && i < proj.nx && j < proj.ny ? { j, i } : null;
}

const enc = (s) => s.replaceAll('[', '%5B').replaceAll(']', '%5D');
const isLegacy = (src, run) => !!(src.legacy && src.legacy_before && run < src.legacy_before);

/** Adressene for en kjøring (dato i UTC, time 0/6/12/18): { sfc, pl }, i dagens eller det eldre formatet. */
export function runUrls(src, run, hh = 12, legacy = isLegacy(src, run)) {
  const dir = `${src.base}${run.slice(0, 4)}/${run.slice(5, 7)}/${run.slice(8, 10)}/`;
  const name = (pat) => dir + pat.replaceAll('{ymd}', run.replaceAll('-', '')).replaceAll('{hh}', String(hh).padStart(2, '0'));
  if (legacy) { const u = name(src.legacy); return { sfc: u, pl: u }; }
  return { sfc: name(src.sfc), pl: name(src.pl) };
}

export function sfcQuery({ j, i }, t0, t1) {
  return SFC.map((v) => enc(`${v}[${t0}:1:${t1}][0][${j}][${i}]`)).join(',');
}
export function plQuery({ j, i }, t0, t1) {
  return [`air_temperature_pl[${t0}:1:${t1}][8:1:12][${j}][${i}]`, `x_wind_pl[${t0}:1:${t1}][10][${j}][${i}]`,
    `y_wind_pl[${t0}:1:${t1}][10][${j}][${i}]`, `relative_humidity_pl[${t0}:1:${t1}][10][${j}][${i}]`].map(enc).join(',');
}

/** Verdiene for ett felt i et OPeNDAP-svar som tekst: [[indekser], verdi], i rekkefølgen de står. */
export function values(text, name) {
  const k = text.indexOf(`${name}.${name}`);
  if (k < 0) return null;
  const block = text.slice(k).split('\n\n')[0], out = [];
  for (const m of block.matchAll(/\n((?:\[\d+\])+), (\S+)/g)) out.push([[...m[1].matchAll(/\d+/g)].map((x) => +x[0]), Number(m[2])]);
  return out;
}

async function get(fetcher, url, env) {
  const headers = {};
  if (env?.USER_AGENT) headers['User-Agent'] = env.USER_AGENT;
  // Svarer ikke kilden, stopper kallet etter 30 s, så timesjobben ikke henger til Workeren stoppes etter 15 min
  const r = await fetcher(url, { headers, signal: AbortSignal.timeout(30e3) });
  if (!r.ok) throw Object.assign(new Error('kilden ' + r.status), { status: r.status });
  return r.text();
}

/** Hent timene t0–t1 fra en kjøring: { sfc: {felt: [verdi per time]}, pl: [[T per trykkflate]], w8: [], rh8: [] }. */
export async function fetchRun(src, point, run, t0, t1, { fetcher = fetch, env = null, hh = 12 } = {}) {
  let last;
  const first = isLegacy(src, run);
  for (const legacy of src.legacy ? [first, !first] : [false]) {
    const u = runUrls(src, run, hh, legacy);
    try {
      const st = await get(fetcher, `${u.sfc}.ascii?${sfcQuery(point, t0, t1)}`, env);
      const pt = await get(fetcher, `${u.pl}.ascii?${plQuery(point, t0, t1)}`, env);
      return parseRun(st, pt, t1 - t0 + 1);
    } catch (e) { last = e; if (e.status !== 404 && e.status !== 400) break; }
  }
  throw last;
}

export function parseRun(sfcText, plText, n) {
  const sfc = {};
  for (const v of SFC) {
    const x = values(sfcText, v);
    if (!x || x.length < n) throw new Error('kilden mangler ' + v);
    sfc[v] = x.map((r) => r[1]);
  }
  const t = values(plText, 'air_temperature_pl'), xw = values(plText, 'x_wind_pl'), yw = values(plText, 'y_wind_pl'), rh = values(plText, 'relative_humidity_pl');
  if (!t || t.length < n * PL.length) throw new Error('kilden mangler trykkflater');
  const pl = [];
  for (const [[h, k], v] of t) (pl[h] ||= [])[k] = v - 273.15;
  return { sfc, pl, w8: xw && yw ? xw.map((r, k) => Math.hypot(r[1], yw[k][1])) : [], rh8: rh ? rh.map((r) => r[1]) : [] };
}

/**
 * Feltene for én dag fra timene (indeks h0 … h0+6 i kjøringen er kl. 09–15 UTC): termikktopp (tørradiabat fra
 * bakketemperaturen til den møter profilen, kappet ved skybasen), skybase, grenselag, temperaturfall bakke–700 hPa,
 * skydekke, kast og vind ved bakken, vind og fukt i 850 hPa og nedbør. Høyder i moh. fra modellterrenget z0.
 */
export function dayFeatures(run, h0, z0) {
  const H = [];
  for (let h = h0; h < h0 + 7; h++) {
    const s = (v) => run.sfc[v][h];
    const T = s('air_temperature_2m') - 273.15, rr = s('relative_humidity_2m'), RH = Math.max(1, rr <= 1.5 ? rr * 100 : rr);
    const a = 17.62, b = 243.12, g = Math.log(RH / 100) + (a * T) / (b + T), Td = (b * g) / (a - g);
    const ps = s('surface_air_pressure') / 100;
    const prof = PL.map((p, k) => [p, run.pl[h][k]]).filter(([p]) => p < ps).sort((x, y) => y[0] - x[0]);
    let z = z0, pp = ps, tp = T;
    const pts = [];
    for (const [p, te] of prof) { z += 29.27 * ((tp + te) / 2 + 273.15) * Math.log(pp / p); pts.push([z, te, p]); pp = p; tp = te; }
    let dry = null, prev = [z0, T];
    for (const [zb, tb] of pts) {
      const ea = T - (9.8 * (prev[0] - z0)) / 1000 - prev[1], eb = T - (9.8 * (zb - z0)) / 1000 - tb;
      if (eb <= 0) { dry = ea <= 0 ? prev[0] : prev[0] + ((zb - prev[0]) * ea) / (ea - eb); break; }
      prev = [zb, tb];
    }
    if (dry == null) dry = pts.length ? pts[pts.length - 1][0] : z0;
    const p7 = pts.find((x) => x[2] === 700), cb = z0 + 125 * (T - Td);
    H.push({ T, Td, dry, cb, top: Math.min(dry, cb), blh: z0 + s('atmosphere_boundary_layer_thickness'), cl: s('cloud_area_fraction'),
      lo: s('low_type_cloud_area_fraction'), cv: s('convective_cloud_area_fraction'), g: s('wind_speed_of_gust'), w: s('wind_speed'),
      w8: run.w8[h] ?? null, rh8: run.rh8[h] ?? null, lr: p7 ? (T - p7[1]) / ((p7[0] - z0) / 1000) : null });
  }
  const mid = H.slice(2, 6); // kl. 11–14 UTC
  const avg = (k) => { const v = mid.map((x) => x[k]).filter((x) => x != null && Number.isFinite(x)); return v.length ? v.reduce((s, x) => s + x, 0) / v.length : null; };
  const max = (k, L = H) => Math.max(...L.map((x) => x[k]));
  const pr = run.sfc.precipitation_amount_acc[h0 + 6] - run.sfc.precipitation_amount_acc[h0];
  const out = { top: max('top'), dry: max('dry'), cb: max('cb'), blh: max('blh'), tmax: max('T'), spread: avg('T') - avg('Td'),
    cl: avg('cl'), lo: avg('lo'), cv: avg('cv'), g: max('g', mid), w: avg('w'), w8: avg('w8'), rh8: avg('rh8'), lr: avg('lr'), pr: Math.max(0, pr) };
  for (const k of Object.keys(out)) out[k] = out[k] == null || !Number.isFinite(out[k]) ? null : Math.round(out[k] * 100) / 100;
  return out;
}

/** Modellterrenget i ruta (moh.), fra geopotensialet i en kjøring. */
export async function fetchZ0(src, point, run, { fetcher = fetch, env = null } = {}) {
  const u = runUrls(src, run, 12);
  const t = await get(fetcher, `${u.sfc}.ascii?${enc(`surface_geopotential[0][0][${point.j}][${point.i}]`)}`, env);
  const v = values(t, 'surface_geopotential');
  if (!v?.length) throw new Error('kilden mangler terreng');
  return Math.round(v[0][1] / 9.80665);
}
