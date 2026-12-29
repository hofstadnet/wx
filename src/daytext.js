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
  };
}
export const daytextConf = (db) => kvConf(db, 'daytext', checkDaytextConf);

export const MAX_TEXT = 350;
export const MAX_TITLE = 60;

export const PROMPT = `Du skriver «Dagen forklart» på Flyvær, en side for paraglider- og hangglidepiloter. Du får en liste med ferdig vurderte fakta fra varselet for ett område og én dag: det som trekker opp, det som trekker ned og annet. Skriv en kort forklaring på norsk bokmål av hvorfor dagen ser bra eller dårlig ut.

Regler:
- Bruk bare faktaene. Vurderingene (innenfor, over, under, svak, sterk) er riktige: gjengi dem, ikke snu dem, og ikke legg til egne vurderinger av tallene.
- Bruk bare tall som står i faktaene, skrevet likt. Ikke regn ut nye tall.
- Si aldri at det er trygt, sikkert, anbefalt eller greit å fly, og gi ikke klarsignal eller frarådning. Piloten vurderer selv.
- Begynn med det viktigste. Er det mest som trekker ned, skal teksten si at dagen ser dårlig ut. Et tall som så vidt er over en grense, gjør ikke alene dagen dårlig.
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
async function settle(db, now, ok, tokens = 0) {
  await db.prepare(`UPDATE daytext_usage SET ${ok ? 'done = done + 1, tokens = tokens + ?2' : 'failed = failed + 1'} WHERE month = ?1`)
    .bind(...(ok ? [monthOf(now), tokens] : [monthOf(now)])).run();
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
      await settle(env.WX_DB, now, true, t.input_tokens + t.output_tokens);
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
