// Eierens oversikt. En rad er én uavhengig henting, også når den gir mange stasjoner.
import { ensureSchema } from './schema.js';
import { FEED_READY, CAMERA_READY } from './schedule.js';

const now = () => Math.floor(Date.now() / 1000);
const images = "mode = 'image' AND image_url IS NOT NULL";
// Det som kan settes på pause: hentinger (feeds), kameraer med bilde og enkeltstasjoner.
const KINDS = ['feeds', 'cameras', 'stations'];

export async function collection(db) {
  await ensureSchema(db);
  const { results: rows } = await db.prepare(`
    SELECT 'feeds' AS kind, f.id AS id, f.station, s.name AS name, s.sensor, COALESCE(NULLIF(s.place,''),s.id) AS place,
           COALESCE(p.label,f.source,s.source,s.credit,f.format) AS provider, COALESCE(f.source,s.source) AS source, f.format, f.enabled,
           f.pause_until, f.fetch_group, f.next_at, f.fails, f.last_obs, f.last_at, ${FEED_READY} AS manual_at
    FROM feeds f LEFT JOIN stations s ON s.id = f.station
    LEFT JOIN sources p ON p.id = COALESCE(f.source,s.source)
    UNION ALL
    SELECT 'cameras', c.id, c.station, c.name, s.name, COALESCE(NULLIF(c.place,''),NULLIF(s.place,''),s.id),
           COALESCE(p.label,c.credit,c.source), c.source, NULL, c.enabled, c.pause_until, c.fetch_group,
           c.retry_at, c.image_fails, NULL, NULLIF(c.archive_at,0), ${CAMERA_READY}
    FROM cameras c LEFT JOIN stations s ON s.id = c.station LEFT JOIN sources p ON p.id = c.source
    WHERE c.mode = 'image' AND c.image_url IS NOT NULL
    ORDER BY kind DESC, name, id`).all();
  // Stasjonene kort, så eieren kan sette én stasjon på pause, også når den hentes i en felles henting. Ingen adresser.
  const { results: stations } = await db.prepare(`
    SELECT s.id, s.name, s.kind, s.source, NULLIF(s.place,'') AS place, s.area, s.pause_until,
           EXISTS (SELECT 1 FROM feeds f WHERE f.station = s.id) AS own
    FROM stations s WHERE s.duplicate_of IS NULL ORDER BY s.name, s.id`).all();
  const { results: sources } = await db.prepare('SELECT id, label, local, sort FROM sources ORDER BY sort, label').all();
  return { at: now(), rows, stations, sources };
}

// Bare eksplisitt valgte rader. Samme id kan forekomme i begge tabeller.
// En pause endrer aldri tillatelsen, tidligere ventetid eller levetiden til bilder.
export async function updateCollection(db, body, at = now()) {
  const { items, seconds, group } = body || {};
  if (!Array.isArray(items) || !items.length || items.length > 5000) throw new RangeError('Velg mellom 1 og 5000 hentinger.');
  const ids = Object.fromEntries(KINDS.map((k) => [k, new Set()]));
  for (const x of items) {
    if (!KINDS.includes(x?.kind) || typeof x.id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,39}$/.test(x.id)) {
      throw new RangeError('Ugyldig henting.');
    }
    ids[x.kind].add(x.id);
  }
  const grouping = group !== undefined;
  // Kategorier gjelder hentingene. En stasjon har bare pause.
  if (grouping && ids.stations.size) throw new RangeError('Stasjoner har ikke kategori.');
  if (grouping) {
    if (seconds !== undefined || typeof group !== 'string' || !/^[\p{L}\p{M}\d ._()-]{0,60}$/u.test(group)) throw new RangeError('Ugyldig kategori.');
  } else if (![-1, 0, 3600, 21600, 86400, 259200, 604800].includes(seconds)) throw new RangeError('Ugyldig pause.');
  const field = grouping ? 'fetch_group' : 'pause_until';
  const value = grouping ? (group.trim() || null) : seconds > 0 ? at + seconds : seconds;
  await ensureSchema(db);
  const work = [];
  for (const kind of KINDS) {
    if (!ids[kind].size) continue;
    const match = `id IN (SELECT value FROM json_each(?1))${kind === 'cameras' ? ' AND ' + images : ''}`;
    const arg = JSON.stringify([...ids[kind]]);
    const check = await db.prepare(`SELECT COUNT(*) AS n FROM ${kind} WHERE ${match}`).bind(arg).first();
    if (check.n !== ids[kind].size) throw new RangeError('Utvalget har endret seg. Oppdater oversikten.');
    // En ny gruppepause skal ikke forkorte en lengre eller ubestemt pause.
    const keep = !grouping && seconds > 0 ? ' AND pause_until BETWEEN 0 AND ?2' : '';
    work.push(db.prepare(`UPDATE ${kind} SET ${field} = ?2 WHERE ${match}${keep}`).bind(arg, value));
  }
  await db.batch(work);
  return { ok: true };
}
