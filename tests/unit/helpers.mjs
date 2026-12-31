// Oppdiktede filer i formatet fields (verdier skilt med mellomrom). Ingen ekte stasjoner, steder eller adresser.

/** Nå-fil med de gitte verdiene. Felt som ikke er gitt, er 0. */
export function currentFile({ kn = 10, gustKn = 14, dir = 200, t = 4.2, rh = 70, p = 1012.3, td = -0.8, cbFt = 2000,
  y = 2026, mo = 7, d = 15, h = 14, mi = 30, s = 5 } = {}) {
  const f = new Array(178).fill('0');
  f[0] = '12345'; f[1] = kn; f[2] = gustKn; f[3] = dir; f[4] = t; f[5] = rh; f[6] = p;
  f[29] = String(h).padStart(2, '0'); f[30] = String(mi).padStart(2, '0'); f[31] = String(s).padStart(2, '0');
  f[32] = 'Teststasjon-00:00:00'; f[35] = d; f[36] = mo; f[72] = td; f[73] = cbFt; f[141] = y; f[177] = '!!X1!!';
  return f.join(' ') + ' ';
}

/** Timefil: 60 verdier per blokk, eldste først. */
export function hourFile({ wind = (i) => i % 10, gust = (i) => (i % 10) + 2, dir = () => 180, t = () => 5, rh = () => 80, p = () => 1010 } = {}) {
  const f = ['12345'];
  for (const fn of [wind, gust, dir, t, rh, p]) for (let i = 0; i < 60; i++) f.push(String(fn(i)));
  for (let i = 0; i < 6 * 60 + 13; i++) f.push('0.0');
  f.push('!!X!!');
  return f.join(' ');
}

/** D1 i minnet nok til testene, med node:sqlite. */
export async function memoryD1() {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(':memory:');
  const stmt = (sql, args = []) => ({
    bind: (...a) => stmt(sql, a),
    run: async () => { const r = db.prepare(sql).run(...args); return { success: true, meta: { changes: Number(r.changes) } }; },
    all: async () => ({ results: db.prepare(sql).all(...args).map((r) => ({ ...r })) }),
    first: async () => { const r = db.prepare(sql).get(...args); return r ? { ...r } : null; },
    _exec: () => (/^\s*select/i.test(sql)
      ? { success: true, results: db.prepare(sql).all(...args).map((r) => ({ ...r })) }
      : { success: true, meta: { changes: Number(db.prepare(sql).run(...args).changes) } }),
  });
  return {
    prepare: (sql) => stmt(sql),
    batch: async (stmts) => stmts.map((s) => s._exec()),
  };
}
