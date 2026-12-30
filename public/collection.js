// Bare eieren. Filtrering er lokal, og en endring gjelder bare de valgte radene.
import { $, el, fmtTime, get, send } from './lib.js';
import { traceparent } from './trace.js';

export function initCollection(refreshFeeds) {
  const field = (key) => $('#fetch-' + key);
  const filters = ['kind', 'provider', 'place', 'group', 'state', 'search'];
  const selected = new Set();
  let rows = [], matches = [], limit = 40, delta = 0, busy = false;
  const now = () => Math.floor(Date.now() / 1000) + delta;
  const paused = (r) => r.pause_until === -1 || r.pause_until > now();
  const state = (r) => paused(r) ? 'paused' : r.enabled ? 'on' : 'off';
  const describe = (r) => [r.name || (r.station === '*' ? 'Felleskilde' : r.station), r.sensor,
    r.kind === 'feeds' ? 'Værstasjon' : 'Webkamera', r.id].filter(Boolean).join(' · ');
  const say = (text, image = null) => {
    field('msg').textContent = text;
    const preview = field('preview');
    if (preview.src) URL.revokeObjectURL(preview.src);
    preview.hidden = !image;
    if (image) { preview.src = URL.createObjectURL(image); preview.alt = text; }
    else preview.removeAttribute('src');
  };

  let timer;
  function manualButton() {
    clearTimeout(timer);
    const r = selected.size === 1 && selected.values().next().value;
    const wait = r && r.manual_at - now();
    const hint = !r ? 'Velg én henting for å hente nå.' : !r.enabled ? 'Hentingen er slått av.'
      : paused(r) ? 'Gjenoppta hentingen først.' : wait > 0 ? 'Vent ' + (wait < 60 ? wait + ' sek.' : Math.ceil(wait / 60) + ' min.') : '';
    field('now').disabled = busy || !!hint;
    field('hint').textContent = hint;
    if (r && r.enabled && !paused(r) && wait > 0) timer = setTimeout(manualButton, wait < 60 ? 1000 : Math.min(60, wait - 59) * 1000);
  }

  function options(key, label, values) {
    const select = field(key), before = select.value;
    select.replaceChildren(new Option(label, ''), ...values.map((x) => new Option(x, x)));
    if (values.includes(before)) select.value = before;
  }

  function count() {
    const n = selected.size;
    field('count').textContent = n + ' valgt av ' + matches.length + ' treff';
    field('all').indeterminate = n > 0 && n !== matches.length;
    field('all').checked = n > 0 && n === matches.length;
    field('all').disabled = !matches.length;
    const items = [...selected];
    field('pause').disabled = !items.some((r) => r.enabled && !paused(r));
    field('resume').disabled = !items.some(paused);
    field('save').disabled = !n || !field('label').value.trim();
    field('remove').disabled = !items.some((r) => r.fetch_group);
    manualButton();
  }

  function item(r) {
    const check = el('input');
    check.type = 'checkbox';
    check.checked = selected.has(r);
    check.onchange = () => { say(''); if (check.checked) selected.add(r); else selected.delete(r); count(); };
    const text = el('span', null, null, el('strong', null, describe(r)));
    text.append(el('span', null, [r.provider, r.place, r.format, r.fetch_group].filter(Boolean).join(' · ')));
    if (r.station === '*') text.append(el('span', 'held', 'Felles henting for flere stasjoner'));
    const info = [r.enabled ? 'På' : 'Av'];
    if (paused(r)) info[0] = r.pause_until === -1 ? 'På pause' : 'Pause til ' + fmtTime(r.pause_until);
    if (r.last_obs) info.push('Siste måling ' + fmtTime(r.last_obs));
    if (r.last_at) info.push('Siste forsøk ' + fmtTime(r.last_at));
    if (r.fails) info.push(r.fails + ' feil på rad');
    if (r.enabled && r.pause_until !== -1 && r.next_at > now() && r.next_at > r.pause_until) {
      info.push('Neste automatiske forsøk tidligst ' + fmtTime(r.next_at));
    }
    text.append(el('span', paused(r) || r.fails ? 'held' : '', info.join(' · ')));
    return el('label', 'fetch-item', null, check, text);
  }

  function render() {
    field('results').replaceChildren(...matches.slice(0, limit).map(item));
    field('more').hidden = matches.length <= limit;
    count();
  }
  function filter() {
    selected.clear();
    limit = 40;
    const q = field('search').value.trim().toLowerCase();
    const match = (key, value) => !field(key).value || field(key).value === value;
    matches = rows.filter((r) => match('kind', r.kind) && match('provider', r.provider) && match('place', r.place)
      && match('group', r.fetch_group) && match('state', state(r))
      && (!q || [describe(r), r.station, r.provider, r.place, r.format, r.fetch_group].join(' ').toLowerCase().includes(q)));
    render();
  }
  function lock(on) {
    busy = on;
    field('controls').disabled = on;
    field('refresh').disabled = on;
    manualButton();
  }
  async function reload() {
    const data = await get('api/admin/collection');
    rows = data.rows;
    delta = data.at - Math.floor(Date.now() / 1000);
    const values = (key) => [...new Set(rows.map((r) => r[key]).filter(Boolean))].sort((a,b) => a.localeCompare(b, 'nb'));
    options('provider', 'Alle leverandører', values('provider'));
    options('place', 'Alle steder', values('place'));
    options('group', 'Alle kategorier', values('fetch_group'));
    field('categories').replaceChildren(...values('fetch_group').map((x) => new Option(x, x)));
    filter();
  }
  async function refresh() {
    if (busy) return;
    lock(true);
    try { await reload(); say(''); }
    catch { rows = []; filter(); say('Kunne ikke hente oversikten. Prøv å oppdatere.'); }
    finally { lock(false); }
  }
  async function fetchNow() {
    if (busy || field('now').disabled || selected.size !== 1) return;
    const [row] = selected, { kind, id } = row;
    if (row.station === '*' && !confirm('Hente nå for alle stasjonene i denne felleshentingen?')) return;
    lock(true);
    say('Henter ' + describe(row) + ' …');
    let message, image;
    try {
      const res = await fetch('api/admin/collection/now', {
        method: 'POST', credentials: 'same-origin', redirect: 'error',
        headers: { 'Content-Type': 'application/json', traceparent: traceparent() }, body: JSON.stringify({ kind, id }),
      });
      if (res.ok && res.headers.get('Content-Type')?.startsWith('image/')) {
        image = await res.blob();
        message = 'Bilde hentet uten arkivering.';
      } else {
        const data = await res.json();
        const labels = { new: kind === 'feeds' ? 'Nye målinger lagret.' : 'Nytt bilde arkivert.',
          same: 'Ingen nye data.', old: 'Bildet er for gammelt til å arkiveres.', error: 'Hentingen feilet. Se ventetiden.' };
        message = res.ok ? labels[data.result] : data.error;
      }
    } catch { /* Oppdater status uten å sende en ny henting. */ }
    try {
      await reload();
      const current = matches.find((r) => r.kind === kind && r.id === id);
      if (current) {
        selected.add(current);
        limit = Math.max(limit, matches.indexOf(current) + 1);
        render();
      }
    } catch {
      rows = [];
      filter();
      message = (message || '') + ' Oppdater oversikten for å se siste status.';
    } finally {
      say(describe(row) + ' · ' + (message || 'Ukjent resultat. Kontroller siste forsøk.'), image);
      lock(false);
    }
    if (kind === 'feeds') await refreshFeeds().catch(() => {});
  }
  async function change(update, action) {
    const affected = [...selected].filter((r) => update.group !== undefined || (update.seconds === 0 ? paused(r) : r.enabled && !paused(r)));
    if (!affected.length || busy) return;
    const shared = affected.filter((r) => r.station === '*').length;
    const list = affected.slice(0, 6).map(describe);
    if (affected.length > list.length) list.push('Og ' + (affected.length - list.length) + ' til');
    if (shared) list.push('OBS! ' + shared + ' felleshentinger gjelder flere stasjoner.');
    if (!confirm([action + ' (' + affected.length + ')?', ...list].join('\n'))) return;
    lock(true);
    let saved = false;
    try {
      const items = affected.map(({ kind, id }) => ({ kind, id }));
      const result = await send('POST', 'api/admin/collection', { ...update, items });
      if (!result.ok) throw new Error('Mangler bekreftelse.');
      saved = true;
      field('label').value = '';
      await Promise.all([reload(), refreshFeeds()]);
      say('Lagret. ' + items.length + ' hentinger valgt.');
    } catch (e) {
      say(saved ? 'Lagret. Oppdater oversikten for å se resultatet.' : 'Kontroller oversikten. ' + e.message);
    } finally { lock(false); }
  }
  for (const key of filters) field(key).oninput = () => { say(''); filter(); };
  field('clear').onclick = () => { for (const k of filters) field(k).value = ''; say(''); filter(); };
  field('label').oninput = count;
  field('all').onchange = () => {
    say('');
    selected.clear();
    if (field('all').checked) for (const r of matches) selected.add(r);
    render();
  };
  field('more').onclick = () => { limit += 40; render(); };
  field('now').onclick = fetchNow;
  field('pause').onclick = () => change({ seconds: Number(field('time').value) }, 'Sett på pause · ' + field('time').selectedOptions[0].text);
  field('resume').onclick = () => change({ seconds: 0 }, 'Fjern pausen og følg vanlig henteplan');
  field('save').onclick = () => change({ group: field('label').value.trim() }, 'Lagre kategori «' + field('label').value.trim() + '»');
  field('remove').onclick = () => change({ group: '' }, 'Fjern kategori');
  field('refresh').onclick = refresh;
  return refresh;
}
