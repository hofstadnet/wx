// Sikkerhetskopi av databasen til R2 (bøtta BACKUP, eller RAW til den finnes, under backup/<dato>/), i tillegg til Time Travel i D1 (30 dager).
//
// Én kopi i uka, laget over flere kjøringer så ingen kjøring blir for stor: hver tabell skrives som gzip-komprimerte
// JSON-linjer i biter på høyst CHUNK rader (backup/<dato>/<tabell>/<nr>.ndjson.gz). Fremdriften ligger i tabellen
// app_kv, så kopien fortsetter der den slapp. Når kopien er ferdig, skrives manifest.json, og kopier eldre enn
// KEEP_DAYS slettes. Kildeadressene i feeds, kildene og kameraene er med, fordi kopien er like privat som databasen.
// Hvilke tabeller som kopieres, står i PLAN.
//
// Manifestet lister hver del (fil, tabell, antall rader og sha-256 av filen), og restore() kontrollerer delene mot
// det før noe leses inn. Mangler en del eller er den endret, stopper gjenopprettingen med en feil.
//
// restore() leser en ferdig kopi tilbake til en tom database (tester og gjenoppretting), og skiller rader som ble satt inn
// fra rader som fantes fra før, like eller i konflikt.

import { ensureSchema } from './schema.js';

// Hva som skjer med hver tabell ved gjenoppretting. Hver tabell i src/schema.js skal stå her (testen i
// tests/unit/drift.test.mjs stopper en ny tabell uten valg):
//   copy     kopieres. Uten disse virker ikke tjenesten fra en tom database: stasjonene og målingene, men også kildene og
//            krediteringen (sources), hvilken vert hver nøkkel sendes til (auth_keys, bare navnet på hemmeligheten, aldri
//            verdien), kameraene med koblingene til startstedene og oppsettet i app_kv (kartet, kildene, kameralistene)
//   rebuild  lages på nytt av jobbene (køen for modellvær)
//   discard  kopieres ikke: driftstall som bare gjelder den gamle databasen, og dagskvoten for tokenene
// Hemmelighetene selv (nøklene til kildene) ligger i Workeren og må legges inn på nytt (docs/drift.md).
export const PLAN = {
  stations: 'copy', feeds: 'copy', areas: 'copy', obs_hour: 'copy', obs: 'copy', backfill: 'copy', model_days: 'copy',
  sources: 'copy', auth_keys: 'copy', cameras: 'copy', camera_takeoffs: 'copy', app_kv: 'copy', places: 'copy', vision_obs: 'copy', vision_usage: 'copy', daytext_usage: 'copy',
  model_need: 'rebuild',
  daytext_cache: 'discard', konto_token_calls: 'discard', metrics_api: 'discard', metrics_feed: 'discard', metrics_fresh: 'discard', metrics_daily: 'discard',
  // Abonnementene hører til nøkkelparet i app_kv 'notify:vapid', som ikke er med; siden abonnerer på nytt (src/webpush.js)
  push_subs: 'discard', fit_notices: 'discard',
};
export const TABLES = Object.keys(PLAN).filter((t) => PLAN[t] === 'copy');
// Primærnøkkel per tabell, for å lese i biter i fast rekkefølge
const KEYS = { stations: ['id'], feeds: ['id'], areas: ['id'], obs_hour: ['station', 'hour'], obs: ['station', 'time'],
  backfill: ['station', 'start'], model_days: ['cell', 'date'], sources: ['id'], auth_keys: ['name'], cameras: ['id'], camera_takeoffs: ['camera', 'takeoff'], app_kv: ['k'], places: ['id'], vision_obs: ['camera', 'at'], vision_usage: ['month'], daytext_usage: ['month'] };
// Rader som ikke kopieres: tilstanden til jobbene i app_kv (fremdriften i kopien og i gjenopprettingen, merket for
// skjemaet, siste kjøring, pauser og testvarsel)
// hører til databasen de ble laget i
const SKIP = { app_kv: `k <> 'backup' AND k <> 'backup_daily' AND k <> 'restore' AND k <> 'schema' AND k NOT LIKE 'job:%' AND k NOT LIKE 'notify:%' AND k NOT LIKE 'backfill:%' AND k NOT LIKE 'camera_sources_at:%'` };
export const CHUNK = 5000;
export const KEEP_DAYS = 35;
const PER_RUN = 10;
const now = () => Math.floor(Date.now() / 1000);

async function gzip(text) {
  return new Response(new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
}
async function sha256(buf) {
  const bytes = ArrayBuffer.isView(buf) ? new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength) : new Uint8Array(buf);
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', Uint8Array.from(bytes)));
  return [...d].map((b) => b.toString(16).padStart(2, '0')).join('');
}
async function gunzip(buf) {
  return new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'))).text();
}

/**
 * Skriver filen og gir nøkkelen den fikk. Bøtta for kopier er låst, så en fil som alt finnes, kan ikke skrives over.
 * Ble kjøringen avbrutt etter at filen var skrevet, men før fremdriften ble lagret, finnes den fra før: er innholdet
 * det samme, brukes den. Er det ikke det (databasen er endret siden), skrives delen under et nytt navn (.1, .2 …).
 */
async function putOnce(bucket, key, body, opts) {
  const want = await sha256(body);
  for (let i = 0; i < 5; i++) {
    const k = i ? `${key}.${i}` : key;
    try {
      await bucket.put(k, body, opts);
      return k;
    } catch (e) {
      const old = await bucket.get(k);
      if (!old) throw e;
      if ((await sha256(await old.arrayBuffer())) === want) return k;
    }
  }
  throw new Error('fikk ikke skrevet delen');
}

async function getState(db) {
  const r = await db.prepare(`SELECT v FROM app_kv WHERE k = 'backup'`).first();
  return r ? JSON.parse(r.v) : null;
}
const setState = (db, s) => db.prepare(`INSERT INTO app_kv (k, v) VALUES ('backup', ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v`)
  .bind(JSON.stringify(s)).run();

/** Én kjøring: starter en ny kopi når det er en uke siden sist, eller når listen over tabeller (TABLES) er endret siden
 *  forrige kopi startet, så en ny tabell kommer med straks og ikke først neste uke. Ellers skrives høyst PER_RUN biter av
 *  den som pågår. Er nye tabeller bare lagt til sist i listen, fortsetter en kopi som pågår, og tar dem med til slutt
 *  (`table` er plassen i listen, og den er den samme). Ellers startes den på nytt. Før 30.12.2026 startet hver ny tabell
 *  kopien på nytt, og kopien som begynte 28.12. ble aldri ferdig. */
export async function backupJob(env, at = now()) {
  const db = env.WX_DB, bucket = env.BACKUP || env.RAW;
  if (!bucket) return { skipped: 'mangler bøtte' };
  await ensureSchema(db);
  let s = await getState(db);
  let changed = s && JSON.stringify(s.tables || []) !== JSON.stringify(TABLES);
  const appended = changed && !s.done && Array.isArray(s.tables) && s.tables.length < TABLES.length && s.tables.every((t, i) => TABLES[i] === t);
  if (appended) { s.tables = TABLES; changed = false; }
  if (!s || changed || (s.done && at - s.started >= 7 * 86400)) {
    s = { date: new Date(at * 1000).toISOString().slice(0, 10), started: at, tables: TABLES, table: 0, after: null, part: 0, rows: {}, parts: [], done: false };
  }
  if (s.done) return { done: true, date: s.date };
  let parts = 0;
  while (parts < PER_RUN && s.table < TABLES.length) {
    const t = TABLES[s.table], k = KEYS[t];
    const cond = [s.after ? `(${k.join(', ')}) > (${k.map(() => '?').join(', ')})` : '', SKIP[t] || ''].filter(Boolean);
    const where = cond.length ? `WHERE ${cond.join(' AND ')}` : '';
    const { results } = await db.prepare(`SELECT * FROM ${t} ${where} ORDER BY ${k.join(', ')} LIMIT ${CHUNK}`)
      .bind(...(s.after || [])).all();
    if (results.length) {
      const body = await gzip(results.map((r) => JSON.stringify(r)).join('\n'));
      const key = await putOnce(bucket, `backup/${s.date}/${t}/${String(s.part).padStart(5, '0')}.ndjson.gz`, body,
        { httpMetadata: { contentType: 'application/gzip' } });
      (s.parts ||= []).push({ key, table: t, rows: results.length, sha256: await sha256(body) });
      s.rows[t] = (s.rows[t] || 0) + results.length;
      s.part++; parts++;
      const last = results[results.length - 1];
      s.after = k.map((c) => last[c]);
    }
    if (results.length < CHUNK) { s.table++; s.after = null; s.part = 0; }
  }
  if (s.table >= TABLES.length) {
    await putOnce(bucket, `backup/${s.date}/manifest.json`, JSON.stringify({ date: s.date, rows: s.rows, tables: TABLES, parts: s.parts }));
    s.done = true;
    // Bøtta for kopier er låst i 30 dager og rydder selv. Bare i bøtta for rådata ryddes det her.
    if (!env.BACKUP) await pruneBackups(bucket, at);
  }
  await setState(db, s);
  return { date: s.date, parts, done: s.done };
}

// Dagskopien: oppsettet (kildene, nøkkelnavnene, stasjonene, strømmene, områdene, kameraene og app_kv) hver natt, ved
// siden av ukekopien, så det som legges inn for hånd, mister høyst ett døgn (målet i docs/restore-drill.md i
// hofstadnet/operations). Samme format som ukekopien under daily/<dato>/, med størrelse og sha-256 per del i manifestet.
// Stedene (places) er bare i ukekopien: de lastes inn fra en fil og endres ikke.
export const DAILY = ['sources', 'auth_keys', 'stations', 'feeds', 'areas', 'cameras', 'camera_takeoffs', 'app_kv'];

/** Lager dagens kopi av oppsettet hvis den mangler, fra kl. 02 UTC (før kopien utenfor Cloudflare kl. 04:17). */
export async function dailyJob(env, at = now()) {
  const db = env.WX_DB, bucket = env.BACKUP || env.RAW;
  if (!bucket) return { skipped: 'mangler bøtte' };
  if (new Date(at * 1000).getUTCHours() < 2) return { skipped: 'for tidlig' };
  await ensureSchema(db);
  const date = new Date(at * 1000).toISOString().slice(0, 10), base = `daily/${date}/`;
  const r = await db.prepare(`SELECT v FROM app_kv WHERE k = 'backup_daily'`).first();
  const st = r ? JSON.parse(r.v) : {};
  if (st.date === date && st.ok) return { skipped: 'tatt i dag', date };
  if (!(await bucket.head(base + 'manifest.json'))) {
    const parts = [], rows = {};
    for (const t of DAILY) {
      const k = KEYS[t];
      let after = null, part = 0;
      rows[t] = 0;
      for (;;) {
        const cond = [after ? `(${k.join(', ')}) > (${k.map(() => '?').join(', ')})` : '', SKIP[t] || ''].filter(Boolean);
        const { results } = await db.prepare(`SELECT * FROM ${t} ${cond.length ? `WHERE ${cond.join(' AND ')}` : ''} ORDER BY ${k.join(', ')} LIMIT ${CHUNK}`)
          .bind(...(after || [])).all();
        if (results.length) {
          const body = await gzip(results.map((x) => JSON.stringify(x)).join('\n'));
          const key = await putOnce(bucket, `${base}${t}/${String(part++).padStart(5, '0')}.ndjson.gz`, body, { httpMetadata: { contentType: 'application/gzip' } });
          parts.push({ key, table: t, rows: results.length, bytes: body.byteLength, sha256: await sha256(body) });
          rows[t] += results.length;
          const last = results[results.length - 1];
          after = k.map((c) => last[c]);
        }
        if (results.length < CHUNK) break;
      }
    }
    await putOnce(bucket, `${base}manifest.json`, JSON.stringify({ date, at: new Date(at * 1000).toISOString(), kind: 'daily', rows, tables: DAILY, parts }));
  }
  // Uten låsen i bøtta for kopier (infra/) ryddes dagskopiene her; med låsen kan de ikke slettes før de er 30 dager
  await pruneBackups(bucket, at, 'daily/');
  await db.prepare(`INSERT INTO app_kv (k, v) VALUES ('backup_daily', ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v`)
    .bind(JSON.stringify({ date, at, ok: true })).run();
  return { date, done: true };
}

/** Sletter kopier eldre enn KEEP_DAYS, men aldri den nyeste ferdige. */
export async function pruneBackups(bucket, at = now(), prefix = 'backup/') {
  const cut = new Date((at - KEEP_DAYS * 86400) * 1000).toISOString().slice(0, 10);
  let cursor, deleted = 0;
  do {
    const page = await bucket.list({ prefix, cursor });
    const old = page.objects.map((o) => o.key).filter((key) => key.slice(prefix.length, prefix.length + 10) < cut);
    if (old.length) { await bucket.delete(old); deleted += old.length; }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return deleted;
}

/** Teller for én gjenoppretting, per tabell: lest, satt inn, like rader som fantes, konflikter og avviste. */
const COUNTS = ['read', 'inserted', 'identical', 'conflicts', 'rejected'];
const same = (a, b) => (a == null && b == null) || a === b || (typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) < 1e-9);

/**
 * Leser kopien fra datoen tilbake til databasen, i biter: høyst maxParts filer per kall. Gi `after` fra forrige svar
 * for å fortsette.
 *
 * Standard er en tom database: har en av tabellene i kopien (utenom app_kv) data fra før, stopper første kall med en feil. Med
 * `merge: true` leses kopien inn i en database som har data (etter Time Travel). Rader som finnes, beholdes da
 * (INSERT OR IGNORE), så nyere data aldri skrives over, og hver rad som ikke ble satt inn, sammenlignes med raden som
 * finnes: like (identical), forskjellige (conflicts) eller avvist av databasen uten at raden finnes (rejected).
 *
 * Hver del kontrolleres mot manifestet (finnes, samme sha-256 og samme antall rader) før den leses inn, og i første
 * kall kontrolleres at alle delene finnes. Ellers stopper den med en feil. Eldre kopier uten liste over delene gir
 * verified: false.
 *
 * Svaret har tallene for dette kallet per tabell (rows = lest, inserted, identical, conflicts, rejected), summen for hele
 * gjenopprettingen så langt (total, lagret i app_kv 'restore'), opptil 20 eksempler på nøkler med konflikt, og
 * `restored`: true først når alle delene er lest inn, kopien er kontrollert mot manifestet og ingen rad var i konflikt
 * eller avvist. done alene betyr bare at alle delene er lest.
 */
export async function restore(env, date, { after = null, maxParts = 8, merge = false, daily = false } = {}) {
  const db = env.WX_DB, bucket = env.BACKUP || env.RAW;
  await ensureSchema(db);
  const man = await bucket.get(`${daily ? 'daily' : 'backup'}/${date}/manifest.json`);
  if (!man) throw new Error('fant ikke kopien');
  const manifest = JSON.parse(await man.text());
  let parts = manifest.parts;
  const verified = Array.isArray(parts);
  if (!verified) {
    // Eldre kopi: delene finnes bare som filer i bøtta
    parts = [];
    for (const t of manifest.tables || []) {
      let cursor;
      do {
        const page = await bucket.list({ prefix: `backup/${date}/${t}/`, cursor });
        for (const o of page.objects) parts.push({ key: o.key, table: t });
        cursor = page.truncated ? page.cursor : undefined;
      } while (cursor);
    }
    parts.sort((a, b) => (a.key < b.key ? -1 : 1));
  }
  let state;
  if (after == null) {
    if (verified) for (const p of parts) if (!(await bucket.head(p.key))) throw new Error(`kopien mangler en del (${p.table})`);
    if (!merge) {
      // app_kv er ikke med: jobbene i en nylig publisert Worker kan ha skrevet der før gjenopprettingen
      for (const t of (daily ? DAILY : TABLES).filter((x) => x !== 'app_kv')) {
        const r = await db.prepare(`SELECT 1 AS x FROM ${t} LIMIT 1`).first();
        if (r) throw new Error(`databasen er ikke tom (${t}). Gjenopprett til en tom database, eller send merge: true for å beholde radene som finnes`);
      }
    }
    state = { date, merge: !!merge, total: Object.fromEntries(COUNTS.map((c) => [c, 0])), examples: [] };
  } else {
    const r = await db.prepare(`SELECT v FROM app_kv WHERE k = 'restore'`).first();
    state = r ? JSON.parse(r.v) : null;
    if (!state || state.date !== date) throw new Error('ukjent fremdrift');
  }
  const start = after == null ? 0 : parts.findIndex((p) => p.key === after) + 1;
  if (after != null && start === 0) throw new Error('ukjent fremdrift');
  const todo = parts.slice(start, start + maxParts);
  const count = Object.fromEntries(COUNTS.map((c) => [c, {}]));
  const add = (c, t, n) => { if (n) { count[c][t] = (count[c][t] || 0) + n; state.total[c] += n; } };
  for (const p of todo) {
    if (!TABLES.includes(p.table)) throw new Error('ukjent tabell i kopien');
    const obj = await bucket.get(p.key);
    if (!obj) throw new Error(`kopien mangler en del (${p.table})`);
    const buf = await obj.arrayBuffer();
    if (verified && (await sha256(buf)) !== p.sha256) throw new Error(`en del av kopien er endret (${p.table})`);
    const list = (await gunzip(buf)).split('\n').filter(Boolean).map((l) => JSON.parse(l));
    if (verified && list.length !== p.rows) throw new Error(`feil antall rader i en del (${p.table})`);
    const key = KEYS[p.table];
    const colsOf = (r) => Object.keys(r).filter((c) => /^[a-z_0-9]+$/.test(c));
    const st = list.map((r) => {
      const cols = colsOf(r);
      return db.prepare(`INSERT OR IGNORE INTO ${p.table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).bind(...cols.map((c) => r[c]));
    });
    const missed = [];
    for (let i = 0; i < st.length; i += 50) {
      const res = await db.batch(st.slice(i, i + 50));
      res.forEach((x, j) => { if (!(x?.meta?.changes > 0)) missed.push(list[i + j]); });
    }
    add('read', p.table, list.length);
    add('inserted', p.table, list.length - missed.length);
    // Radene som ikke ble satt inn: finnes de med samme innhold, med annet innhold, eller ikke i det hele tatt?
    for (let i = 0; i < missed.length; i += 50) {
      const chunk = missed.slice(i, i + 50);
      const found = await db.batch(chunk.map((r) => db.prepare(`SELECT * FROM ${p.table} WHERE ${key.map((c) => `${c} = ?`).join(' AND ')}`)
        .bind(...key.map((c) => r[c] ?? null))));
      chunk.forEach((r, j) => {
        const cur = found[j]?.results?.[0];
        if (!cur) { add('rejected', p.table, 1); return; }
        if (colsOf(r).every((c) => same(r[c], cur[c]))) { add('identical', p.table, 1); return; }
        add('conflicts', p.table, 1);
        if (state.examples.length < 20) state.examples.push({ table: p.table, key: key.map((c) => r[c]) });
      });
    }
  }
  const last = todo.length ? todo[todo.length - 1].key : after;
  const done = start + todo.length >= parts.length;
  await db.prepare(`INSERT INTO app_kv (k, v) VALUES ('restore', ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v`).bind(JSON.stringify(state)).run();
  const restored = done && verified && state.total.conflicts === 0 && state.total.rejected === 0;
  return { rows: count.read, inserted: count.inserted, identical: count.identical, conflicts: count.conflicts, rejected: count.rejected,
    total: state.total, conflict_examples: state.examples, merge: state.merge, after: last, done, verified, restored };
}

/** De ferdige kopiene, nyeste først: [{ date, rows }]. */
export async function listBackups(env) {
  const bucket = env.BACKUP || env.RAW;
  if (!bucket) return [];
  const out = [];
  let cursor;
  do {
    const page = await bucket.list({ prefix: 'backup/', cursor });
    for (const o of page.objects) {
      if (!o.key.endsWith('/manifest.json')) continue;
      const m = await bucket.get(o.key);
      if (m) { const j = JSON.parse(await m.text()); out.push({ date: j.date, rows: j.rows }); }
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return out.sort((a, b) => (a.date < b.date ? 1 : -1));
}
