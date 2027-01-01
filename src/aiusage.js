// Forbruket av språkmodellene i Været denne og forrige måned, til KI-kostnaden i Status (detail.ai i
// hofstadnet-status/1). Bare antall kall og tokens per funksjon, aldri innhold, bilder eller steder. Modellen er den i
// oppsettet nå (app_kv). Status regner kostnaden selv med sine priser. tokens er det som ikke er delt i inn og ut
// (kall fra før kolonnene in_tok og out_tok kom).
import { daytextConf } from './daytext.js';
import { visionConf } from './vision.js';

const monthOf = (t) => new Date(t).toISOString().slice(0, 7);
const PARTS = [
  { id: 'daytext', table: 'daytext_usage', conf: daytextConf, model: (c) => c?.models?.[0] ?? null },
  { id: 'vision', table: 'vision_usage', conf: visionConf, model: (c) => c?.model ?? null },
];

export async function aiUsage(db, now = Date.now()) {
  const m = monthOf(now), d = new Date(now), prev = monthOf(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1));
  const out = [];
  for (const p of PARTS) {
    const [conf, rows] = await Promise.all([p.conf(db).catch(() => null),
      db.prepare(`SELECT month, done, failed, tokens, in_tok, out_tok FROM ${p.table} WHERE month IN (?1, ?2)`).bind(m, prev).all()
        .then((r) => r.results || []).catch(() => [])]);
    for (const r of rows) {
      const i = r.in_tok || 0, o = r.out_tok || 0;
      out.push({ id: p.id, month: r.month, model: p.model(conf), calls: r.done || 0, failed: r.failed || 0, in_tok: i, out_tok: o,
        tokens: Math.max(0, (r.tokens || 0) - i - o), cap: r.month === m && conf ? conf.max_month : null });
    }
  }
  return out;
}
