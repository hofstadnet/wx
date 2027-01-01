// «Dagen forklart» (en prøve): en kort tekst om hvorfor flydagen ser bra eller dårlig ut, skrevet av en språkmodell
// ut fra fakta som koden alt har vurdert. Ingenting her er koblet til Flyværet ennå, og ingenting går av seg selv:
// prøven kjøres bare når eieren ber om den (POST /api/admin/daytext/trial, eller app_kv 'daytext_trial' som jobben
// tar én gang og sletter).
//
// Hvorfor koden vurderer først: i prøven 29.12.2026 tolket modellene rå tall feil i halvparten av tekstene (blant annet
// en skybase under startstedet som «godt over minimum»). Når hvert tall alt er vurdert mot grensene (trekker opp, trekker
// ned, ellers), skal modellen bare skrive. Teksten kontrolleres etterpå: alle tall må stå i inndataene, ingen ord som
// lover noe om sikkerhet, og lengden er begrenset.
//
// Oppsettet står bare i databasen (app_kv 'daytext', JSON): { url, models, auth, headers, effort, max_month }.
// models er modellene prøven kan velge mellom (den første er standard). auth er navnet på nøkkelen i auth_keys
// (mode 'header'), og nøkkelen selv ligger i hemmeligheten med samme navn. Uten oppsett eller nøkkel er det av.
// max_month er taket for antall kall i måneden (standard 50), ført i tabellen daytext_usage og reservert før hvert kall,
// adskilt fra taket for bildevurderingen.
import { kvConf, httpsUrl } from './kvconf.js';
import { authSpecs, authSpec } from './auth.js';

const MODEL = /^[a-z0-9._-]{2,60}$/i;
const num = (v, lo, hi, d) => (Number.isFinite(v) && v >= lo && v <= hi ? v : d);

export function checkDaytextConf(c) {
  if (!c || typeof c !== 'object' || !httpsUrl(c.url)) return null;
  const models = (Array.isArray(c.models) ? c.models : []).filter((m) => typeof m === 'string' && MODEL.test(m)).slice(0, 4);
  if (!models.length || typeof c.auth !== 'string' || !/^[A-Z][A-Z0-9_]{1,40}$/.test(c.auth)) return null;
  return {
    url: c.url, models, auth: c.auth,
    headers: Object.fromEntries(Object.entries(c.headers && typeof c.headers === 'object' ? c.headers : {})
      .filter(([k, v]) => /^[a-z][a-z0-9-]{1,40}$/.test(k) && typeof v === 'string' && /^[\w.,-]{1,40}$/.test(v)).slice(0, 4)),
    effort: ['low', 'medium', 'high'].includes(c.effort) ? c.effort : 'low',
    max_month: num(c.max_month, 0, 5000, 50),
    // Hvem som ser teksten på Flyvær: 'off' (bare prøven), 'owner' eller 'all' (alle innloggede)
    audience: ['off', 'owner', 'all'].includes(c.audience) ? c.audience : 'off',
  };
}
export const daytextConf = (db) => kvConf(db, 'daytext', checkDaytextConf);

export const MAX_TEXT = 350;
export const MAX_TITLE = 60;

export const PROMPT = `Du skriver «Dagen forklart» på Flyvær, en side for paraglider- og hangglidepiloter. Du får en liste med ferdig vurderte fakta fra varselet for ett område og én dag: det som trekker opp, det som trekker ned og annet, og noen ganger konklusjonen fra koden (bra, blandet eller dårlig). Skriv en kort forklaring på norsk bokmål av hvorfor dagen ser bra eller dårlig ut.

Regler:
- Bruk bare faktaene. Vurderingene (innenfor, over, under, svak, sterk) er riktige: gjengi dem, ikke snu dem, og ikke legg til egne vurderinger av tallene.
- Bruk bare tall som står i faktaene, skrevet likt. Ikke regn ut nye tall.
- Si aldri at det er trygt, sikkert, anbefalt eller greit å fly, og gi ikke klarsignal eller frarådning. Piloten vurderer selv.
- Begynn med det viktigste. Er konklusjonen gitt, skal teksten følge den. Er det mest som trekker ned, skal teksten si at dagen ser dårlig ut. Et tall som så vidt er over en grense, gjør ikke alene dagen dårlig.
- Ingen navn på personer, klubber eller værmodeller.
- Tittel høyst ${MAX_TITLE} tegn. Tekst 2–3 setninger, høyst ${MAX_TEXT} tegn. Ingen lister eller emoji.`;

export const SCHEMA = {
  type: 'object', additionalProperties: false, required: ['tittel', 'tekst'],
  properties: { tittel: { type: 'string' }, tekst: { type: 'string' } },
};

const line = (s) => (typeof s === 'string' ? s.replace(/[\u0000-\u001f<>]/g, ' ').trim().slice(0, 200) : '');
const list = (a) => (Array.isArray(a) ? a.map(line).filter(Boolean).slice(0, 12) : []);

/** Faktaene for ett område og én dag, med bare korte tekster. Gir null når det ikke er noe å skrive om. */
export function cleanFacts(f) {
  if (!f || typeof f !== 'object') return null;
  const out = { omrade: line(f.omrade).slice(0, 100), dato: /^\d{4}-\d{2}-\d{2}$/.test(f.dato) ? f.dato : '',
    trekker_opp: list(f.trekker_opp), trekker_ned: list(f.trekker_ned), ellers: list(f.ellers) };
  if (['bra', 'blandet', 'dårlig'].includes(f.konklusjon)) out.konklusjon = f.konklusjon;
  return out.omrade && out.dato && (out.trekker_opp.length || out.trekker_ned.length) ? out : null;
}

const NUM = /\d+(?:[.,]\d+)?/g;
const norm = (s) => String(s).replace(/(\d),(\d)/g, '$1.$2');
const BAD = /\btrygg?t?\b|\bsikkert\b|anbefal|greit å fly|klarsignal|fraråd|garanter/i;

/**
 * Kontrollen av en tekst mot faktaene: tall som ikke står der (datoen teller), ord som lover noe om sikkerhet, og
 * lengden. Gir en liste med problemer, tom når teksten kan vises.
 */
export function checkText(facts, { tittel = '', tekst = '' } = {}) {
  const have = new Set((norm(JSON.stringify(facts)).match(NUM) || []).map(Number));
  const [y, mo, d] = String(facts.dato || '').split('-').map(Number);
  for (const p of [y, mo, d]) have.add(p);
  // Datoen skrevet som 10.06 eller 10.6.2026 er ikke et desimaltall
  const date = new RegExp(`\\b0?${d}\\.0?${mo}\\.?(?:${y})?`, 'g');
  const s = norm(`${tittel} ${tekst}`).replace(date, ' ');
  const issues = [];
  const extra = [...new Set((s.match(NUM) || []).map(Number).filter((n) => !have.has(n)))];
  if (extra.length) issues.push(`tall som ikke står i faktaene: ${extra.join(', ')}`);
  const bad = s.match(BAD);
  if (bad) issues.push(`ord som ikke skal brukes: ${bad[0]}`);
  if (tekst.length > MAX_TEXT) issues.push(`teksten er for lang (${tekst.length} tegn)`);
  if (tittel.length > MAX_TITLE) issues.push(`tittelen er for lang (${tittel.length} tegn)`);
  if (!tekst.trim()) issues.push('tom tekst');
  return issues;
}

const monthOf = (now) => new Date(now).toISOString().slice(0, 7);
/** Reserverer ett kall i måneden. Gir true når det var plass. */
export async function reserve(db, conf, now) {
  const m = monthOf(now);
  await db.prepare('INSERT OR IGNORE INTO daytext_usage (month) VALUES (?)').bind(m).run();
  const r = await db.prepare('UPDATE daytext_usage SET reserved = reserved + 1 WHERE month = ?1 AND reserved < ?2').bind(m, conf.max_month).run();
  return (r.meta?.changes || 0) === 1;
}
/** Fører ett kall. u er { in, out } med tokens fra svaret; summen føres også i tokens. */
async function settle(db, now, ok, u = {}) {
  const i = u.in || 0, o = u.out || 0;
  await db.prepare(`UPDATE daytext_usage SET ${ok ? 'done = done + 1, tokens = tokens + ?2 + ?3, in_tok = in_tok + ?2, out_tok = out_tok + ?3' : 'failed = failed + 1'} WHERE month = ?1`)
    .bind(...(ok ? [monthOf(now), i, o] : [monthOf(now)])).run();
}
/** Forbruket i måneden: { month, reserved, done, failed, tokens }. */
export async function usage(db, now = Date.now()) {
  const m = monthOf(now);
  return (await db.prepare('SELECT month, reserved, done, failed, tokens FROM daytext_usage WHERE month = ?').bind(m).first())
    || { month: m, reserved: 0, done: 0, failed: 0, tokens: 0 };
}

/** Ber modellen skrive teksten for ett sett fakta. Gir { tittel, tekst, input_tokens, output_tokens } eller kaster kort. */
export async function write(env, conf, model, facts, { fetcher = fetch, specs } = {}) {
  const s = authSpec(specs || await authSpecs(env.WX_DB), conf.auth);
  const key = env[conf.auth];
  if (!s || s.mode !== 'header' || !key) throw new Error('mangler nøkkel');
  const u = new URL(conf.url);
  if (u.hostname !== s.host || u.protocol !== 'https:') throw new Error('nøkkelen hører til en annen vert');
  const body = {
    model, max_tokens: 3000, system: PROMPT,
    output_config: { effort: conf.effort, format: { type: 'json_schema', schema: SCHEMA } },
    messages: [{ role: 'user', content: JSON.stringify(facts) }],
  };
  const r = await fetcher(conf.url, { method: 'POST', body: JSON.stringify(body), headers: { ...conf.headers, 'content-type': 'application/json', [s.param]: key } });
  if (!r.ok) throw new Error(`svar ${r.status}`);
  const j = await r.json();
  if (j.stop_reason !== 'end_turn') throw new Error(`stopp ${String(j.stop_reason).slice(0, 30)}`);
  let out;
  try { out = JSON.parse((j.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('')); } catch { throw new Error('ugyldig svar'); }
  const clip = (v, n) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f<>]/g, ' ').trim().slice(0, n) : '');
  return { tittel: clip(out?.tittel, 200), tekst: clip(out?.tekst, 1000), input_tokens: j.usage?.input_tokens || 0, output_tokens: j.usage?.output_tokens || 0 };
}

/**
 * Prøven: skriver tekster for opptil 12 sett fakta med én modell fra oppsettet, og kontrollerer hver tekst. Hvert kall
 * reserverer en plass under taket før det sendes. Lagrer ingenting utover forbruket. Bare eieren.
 */
export async function daytextTrial(env, { model, items, fetcher = fetch, now = Date.now() } = {}) {
  const conf = await daytextConf(env.WX_DB);
  if (!conf || !env[conf.auth]) return { error: '«Dagen forklart» er ikke satt opp' };
  const m = model == null ? conf.models[0] : conf.models.find((x) => x === model);
  if (!m) return { error: 'Ukjent modell' };
  const list = (Array.isArray(items) ? items : []).slice(0, 12);
  if (!list.length) return { error: 'Ingen fakta' };
  const specs = await authSpecs(env.WX_DB);
  const results = [];
  for (const it of list) {
    const id = String(it?.id ?? '').slice(0, 40);
    const facts = cleanFacts(it?.facts);
    if (!facts) { results.push({ id, error: 'ugyldige fakta' }); continue; }
    if (!await reserve(env.WX_DB, conf, now)) { results.push({ id, error: 'Taket for måneden er nådd' }); break; }
    try {
      const t = await write(env, conf, m, facts, { fetcher, specs });
      await settle(env.WX_DB, now, true, { in: t.input_tokens, out: t.output_tokens });
      results.push({ id, ...t, issues: checkText(facts, t) });
    } catch (e) {
      await settle(env.WX_DB, now, false);
      results.push({ id, error: String(e.message).slice(0, 60) });
    }
  }
  return { model: m, results };
}

/**
 * En bestilt prøve (app_kv 'daytext_trial', JSON { model, items } eller en liste med høyst fire slike) kjøres én gang
 * og slettes. Svaret legges i app_kv 'daytext_trial_result', så det kan leses fra databasen. Gir svaret, eller null.
 */
export async function daytextJob(env, { fetcher = fetch, now = Date.now() } = {}) {
  await pruneDaytext(env.WX_DB, now).catch(() => 0);
  const row = await env.WX_DB.prepare("SELECT v FROM app_kv WHERE k = 'daytext_trial'").first().catch(() => null);
  if (!row) return null;
  await env.WX_DB.prepare("DELETE FROM app_kv WHERE k = 'daytext_trial'").run();
  let runs = [];
  try { runs = [].concat(JSON.parse(row.v) || []).slice(0, 4); } catch { runs = []; }
  const out = [];
  for (const r of runs) out.push(await daytextTrial(env, { model: r?.model, items: r?.items, fetcher, now }));
  await env.WX_DB.prepare("INSERT INTO app_kv (k, v) VALUES ('daytext_trial_result', ?1) ON CONFLICT(k) DO UPDATE SET v = ?1")
    .bind(JSON.stringify({ at: new Date(now).toISOString(), runs: out })).run();
  const texts = out.flatMap((r) => r.results || []);
  return { trial: texts.filter((t) => !t.error).length, failed: texts.filter((t) => t.error).length };
}

// --- Flyvær: én tekst per område og dag -------------------------------------------------------------------------------
//
// Faktaene lages av koden fra flyværet for området (src/outlookarea.js), med de samme grensene som Flyvær bruker
// (LIMITS i svaret). Samme fakta gir samme tekst: den lagres i daytext_cache under SHA-256 av faktaene og modellen, og
// deles av alle som ser de samme startstedene. Bare navn på startsteder og tall fra varselet sendes ut, aldri noe om
// brukeren. Består ikke teksten kontrollen, eller er taket nådd, vises malteksten fra koden i stedet.

const REASON = { wind: 'for mye vind', gust: 'for sterke kast', rain: 'nedbør', base: 'for lav skybase', dir: 'vind utenfor sektoren', unknown: 'mangler i varselet' };
const COMPASS = ['nord', 'nordnordøst', 'nordøst', 'østnordøst', 'øst', 'østsørøst', 'sørøst', 'sørsørøst', 'sør', 'sørsørvest', 'sørvest', 'vestsørvest', 'vest', 'vestnordvest', 'nordvest', 'nordnordvest'];
const dec = (v) => String(Math.round(v * 10) / 10).replace('.', ',');
const pad = (h) => String(h).padStart(2, '0');
const names = (a) => (a.length > 1 ? `${a.slice(0, -1).join(', ')} og ${a.at(-1)}` : a[0] || '');
const CACHE_DAYS = 14;

/** «kl. 11–14» fra tidsrommene til en dag (timene er slutten av hver time), eller ''. */
function hoursText(d) {
  const ps = Array.isArray(d.periods) && d.periods.length ? d.periods.filter((p) => Array.isArray(p.h)) : d.best ? [{ h: d.best }] : [];
  return ps.length ? `kl. ${ps.map((p) => `${pad(p.h[0] - 1)}–${pad(p.h[1])}`).join(' og ')}` : '';
}

/**
 * Faktaene for området og dagen fra flyværet: { omrade, dato, konklusjon, trekker_opp, trekker_ned, ellers }, eller null
 * når ingen startsteder har timer å vurdere (mørketid, dagen har vært). omrade er en kort tekst om utvalget.
 */
export function areaFacts(outlook, date, omrade = 'området') {
  const L = { WIND_MAX: 6, GUST_MAX: 8, ...(outlook?.limits || {}) };
  const rows = (outlook?.sites || []).map((s) => ({ s, d: (s.days || []).find((x) => x.date === date) })).filter((x) => x.d);
  // Beste sted først: svaret fra «Kan det passe nå?»-regelen (fit, som rutenettet på Fremover), så flest timer på rad
  // som kan passe, så andelen. Eldre svar uten fit sorteres bare på andelen.
  const rank = (d) => ({ yes: 0, maybe: 1, no: 2 }[d.fit?.state] ?? 1);
  const span = (d) => (d.fit?.from && d.fit?.to ? Date.parse(d.fit.to) - Date.parse(d.fit.from) : 0);
  const rated = rows.filter((x) => x.d.score != null).sort((a, b) => (a.d.fit && b.d.fit ? rank(a.d) - rank(b.d) || span(b.d) - span(a.d) : 0)
    || b.d.score - a.d.score || b.d.agree - a.d.agree);
  if (!rated.length) return null;
  const up = [], down = [], other = [];
  const top = rated[0], nm = (x) => x.s.name || 'et startsted';
  const best = top.d.score;
  // Konklusjonen kommer fra koden. Med fit: samme svar som ruta for stedet på Fremover (kan passe = bra, vanskelig =
  // blandet, trolig ikke = dårlig), så teksten aldri sier noe annet enn rutenettet. Ellers andelen og enigheten.
  const agreeOk = top.d.models ? top.d.agree * 2 >= top.d.models : false;
  const konklusjon = top.d.fit ? { yes: 'bra', maybe: 'blandet', no: 'dårlig' }[top.d.fit.state]
    : best >= 60 && agreeOk ? 'bra' : best >= 30 ? 'blandet' : 'dårlig';
  const when = hoursText(top.d);
  if (top.d.fit?.state === 'yes' && top.d.fit.from && top.d.fit.to) {
    const h = (iso) => pad(+new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Oslo', hour: '2-digit', hourCycle: 'h23' }).format(new Date(iso)));
    up.push(`${nm(top)} kan passe kl. ${h(top.d.fit.from)}–${h(top.d.fit.to)}, minst tre timer på rad`);
  } else if (top.d.fit?.state === 'maybe') down.push(`ingen steder har tre timer på rad som kan passe, ${nm(top)} er nærmest`);
  (best >= 50 ? up : down).push(best >= 50
    ? `${nm(top)} har ${best} % av timene innenfor grensene${when ? `, best ${when}` : ''}`
    : `beste sted, ${nm(top)}, har bare ${best} % av timene innenfor grensene`);
  if (top.d.models) (agreeOk ? up : down).push(`${agreeOk ? '' : 'bare '}${top.d.agree} av ${top.d.models} modeller gir minst tre timer innenfor grensene på ${nm(top)}`);
  if (Array.isArray(top.d.wind_ms)) {
    const [lo, , hi] = top.d.wind_ms;
    (hi <= L.WIND_MAX ? up : down).push(hi <= L.WIND_MAX ? `vinden på ${nm(top)} er ${dec(lo)}–${dec(hi)} m/s, innenfor grensen på ${L.WIND_MAX} m/s`
      : `vinden på ${nm(top)} går opp til ${dec(hi)} m/s, over grensen på ${L.WIND_MAX} m/s`);
  }
  if (top.d.gust_max_ms != null) (top.d.gust_max_ms <= L.GUST_MAX ? up : down).push(`kast opp til ${dec(top.d.gust_max_ms)} m/s på ${nm(top)}, ${top.d.gust_max_ms <= L.GUST_MAX ? 'innenfor' : 'over'} grensen på ${L.GUST_MAX} m/s`);
  // Det som oftest stopper timene, på de stedene der det er grunnen
  const why = new Map();
  for (const x of rated) if (x.d.reason && REASON[x.d.reason]) why.set(x.d.reason, [...(why.get(x.d.reason) || []), nm(x)]);
  const main = [...why].sort((a, b) => b[1].length - a[1].length)[0];
  if (main) down.push(main[0] === 'unknown' ? `varselet mangler kast, nedbør eller skybase for ${names(main[1].slice(0, 3))}`
    : `${REASON[main[0]]} er det som oftest stopper timene på ${names(main[1].slice(0, 3))}${main[1].length > 3 ? ` og ${main[1].length - 3} steder til` : ''}`);
  // Termikken fra standardmodellen (fc/src/thermal.js): over startstedet eller ikke
  const th = rated.filter((x) => x.d.thermal?.ceiling_m != null && Number.isFinite(x.s.elevation_m))
    .map((x) => ({ x, above: x.d.thermal.ceiling_m - x.s.elevation_m })).sort((a, b) => b.above - a.above);
  if (th.length && th[0].above >= 300) up.push(`termikk til ca. ${Math.round(th[0].x.d.thermal.ceiling_m)} moh på ${nm(th[0].x)}, ${Math.round(th[0].above)} m over starten`);
  else if (th.length) down.push('lite eller ingen termikk over startstedene');
  else other.push('termikkvarselet mangler for denne dagen');
  if (th.some((t) => t.x.d.thermal.cape_max >= 300)) down.push('fare for byger');
  if (top.d.twilight) down.push('mørketid: bare noen timer i skumring midt på dagen');
  if (top.d.dir_deg != null) other.push(`vinden kommer fra ${COMPASS[Math.round((((top.d.dir_deg % 360) + 360) % 360) / 22.5) % 16]} på ${nm(top)}`);
  if (rated.length > 1) {
    const next = rated.slice(1, 3).map((x) => `${nm(x)} ${x.d.score} %`);
    other.push(`${rated.length} startsteder med varsel, neste beste: ${names(next)}`);
  }
  return { omrade: String(omrade).slice(0, 100), dato: date, konklusjon, trekker_opp: up.slice(0, 8), trekker_ned: down.slice(0, 8), ellers: other.slice(0, 6) };
}

const TITLE = { bra: 'Dagen ser bra ut', blandet: 'Blandet dag', 'dårlig': 'Dagen ser dårlig ut' };
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
/** Malteksten fra koden, uten KI: konklusjonen og det viktigste som trekker ned og opp. */
export function templateText(f) {
  const first = f.konklusjon === 'bra' ? [...f.trekker_opp.slice(0, 2), ...f.trekker_ned.slice(0, 1)] : [...f.trekker_ned.slice(0, 2), ...f.trekker_opp.slice(0, 1)];
  let tekst = first.map((x) => `${cap(x)}.`).join(' ');
  while (tekst.length > MAX_TEXT && first.length > 1) { first.pop(); tekst = first.map((x) => `${cap(x)}.`).join(' '); }
  return { tittel: TITLE[f.konklusjon] || 'Dagen forklart', tekst: tekst.slice(0, MAX_TEXT) };
}

async function sha256(s) {
  const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
}

/**
 * Teksten for et sett fakta: fra lageret, ellers skrevet av modellen nå (innenfor taket) og lagret, ellers malteksten.
 * Gir { tittel, tekst, ai, konklusjon }. Et kall som allerede er i gang for de samme faktaene, gir malteksten så lenge.
 */
export async function daytextFor(env, facts, { conf, fetcher = fetch, now = Date.now() } = {}) {
  const f = cleanFacts(facts);
  if (!f) return null;
  const tmpl = { ...templateText(f), ai: false, konklusjon: f.konklusjon || null };
  conf = conf || await daytextConf(env.WX_DB);
  if (!conf || !env[conf.auth]) return tmpl;
  const model = conf.models[0];
  const key = await sha256(JSON.stringify({ model, prompt: PROMPT, f }));
  const db = env.WX_DB;
  const hit = await db.prepare('SELECT tittel, tekst, ai FROM daytext_cache WHERE hash = ?').bind(key).first();
  if (hit) return hit.tekst ? { tittel: hit.tittel, tekst: hit.tekst, ai: !!hit.ai, konklusjon: tmpl.konklusjon } : tmpl;
  // Plassholder først, så samtidige visninger ikke sender det samme kallet flere ganger
  const claim = await db.prepare('INSERT OR IGNORE INTO daytext_cache (hash, at, model) VALUES (?1, ?2, ?3)').bind(key, now, model).run();
  if ((claim.meta?.changes || 0) !== 1) return tmpl;
  if (!await reserve(db, conf, now)) { await db.prepare('DELETE FROM daytext_cache WHERE hash = ?').bind(key).run(); return tmpl; }
  try {
    const t = await write(env, conf, model, f, { fetcher });
    await settle(db, now, true, { in: t.input_tokens, out: t.output_tokens });
    const ok = !checkText(f, t).length;
    const out = ok ? { tittel: t.tittel, tekst: t.tekst } : { tittel: tmpl.tittel, tekst: tmpl.tekst };
    await db.prepare('UPDATE daytext_cache SET tittel = ?2, tekst = ?3, ai = ?4 WHERE hash = ?1').bind(key, out.tittel, out.tekst, ok ? 1 : 0).run();
    return { ...out, ai: ok, konklusjon: tmpl.konklusjon };
  } catch {
    await settle(db, now, false);
    await db.prepare('DELETE FROM daytext_cache WHERE hash = ?').bind(key).run();
    return tmpl;
  }
}

/** Sletter tekster eldre enn CACHE_DAYS og plassholdere som ble stående (kall som stoppet underveis). */
export async function pruneDaytext(db, now = Date.now()) {
  const r = await db.prepare('DELETE FROM daytext_cache WHERE at < ?1 OR (tekst IS NULL AND at < ?2)').bind(now - CACHE_DAYS * 864e5, now - 600e3).run();
  return r.meta?.changes || 0;
}

/** Kort tekst om området fra svaret til outlookForArea, uten posisjon. */
export function areaLabel(a) {
  if (!a) return 'området';
  if (a.kind === 'club' || a.kind === 'place') return `startstedene innen ${a.km} km fra ${a.name || 'det valgte stedet'}`;
  if (a.kind === 'near') return `startstedene innen ${a.km} km`;
  if (a.kind === 'all') return 'alle startstedene';
  return a.name ? `startstedene i ${a.name}` : 'området';
}
