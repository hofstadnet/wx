// Styringssiden for eieren: stasjoner og kilder. Adressene til kildene vises bare her og ligger bare i databasen.

import { $, el, num, fmtTime, ageText, get, send, credit, HttpError, ownSiteOnly } from './lib.js';
import { initCollection } from './collection.js';

let refreshCollection;

const status = (t) => { $('#admin-status').textContent = t; };

function cell(tr, text, cls) {
  const td = el('td', cls, text);
  tr.append(td);
  return td;
}

function button(text, onClick) {
  const b = el('button', null, text);
  b.type = 'button';
  b.addEventListener('click', async () => {
    b.disabled = true;
    try { await onClick(); } catch (e) { status(e.message); } finally { b.disabled = false; }
  });
  return b;
}

/** Sektorene som tekst til skjemaet: «200-280, 180-200:marginal». */
function sectorsText(sectors) {
  if (!Array.isArray(sectors)) return '';
  return sectors.map((s) => (Array.isArray(s) ? { from: s[0], to: s[1], quality: s[2] } : s))
    .filter((s) => s && Number.isFinite(s.from) && Number.isFinite(s.to))
    .map((s) => `${s.from}-${s.to}${s.quality === 'marginal' ? ':marginal' : ''}`).join(', ');
}

function fillStation(s) {
  const f = $('#station-form');
  f.closest('details').open = true;
  const v = { id: s.id, name: s.name, lat: s.lat, lon: s.lon, masl: s.elevation_m, area: s.area, site: s.site_auto ? '' : (s.site || ''), sectors: s.sectors_auto ? '' : sectorsText(s.sectors),
    credit: s.credit, kind: s.kind, visibility: s.visibility, credit_url: s.credit_url, owner_name: s.owner?.name, owner_url: s.owner?.url };
  for (const [k, val] of Object.entries(v)) if (f.elements[k]) f.elements[k].value = val ?? '';
  f.elements.notify.checked = !!s.notify;
  f.scrollIntoView({ behavior: 'smooth', block: 'start' });
  f.elements.name.focus();
}

async function showStations() {
  const body = $('#station-list tbody');
  const list = await get('api/v1/stations');
  body.replaceChildren(...list.map((s) => {
    const tr = el('tr');
    const name = cell(tr, '');
    name.append(el('strong', null, s.name), el('span', 'credit', `ID ${s.id}`));
    if (s.place) name.append(el('span', 'credit', `Sted ${s.place}${s.sensor ? ` · ${s.sensor}` : ''} (egen stasjon, gruppert med samme sted på forsiden)`));
    if (s.credit || s.credit_url) name.append(credit(s));
    if (s.alert) name.append(el('span', 'credit flag', `⚠ ${s.alert}`));
    if (s.notify) name.append(el('span', 'credit', 'Varsel på e-post'));
    cell(tr, s.area || '–');
    cell(tr, s.visibility === 'owner' ? 'Bare meg' : s.visibility === 'vip' ? 'VIP og Admin' : 'Alle');
    const o = s.latest;
    cell(tr, o ? `${ageText(o.time)} · ${num(o.wind_ms)} m/s` : 'Ingen');
    const act = cell(tr, '', 'actions');
    act.append(
      button('Endre', async () => fillStation(s)),
      button('Slett', async () => {
        if (!confirm(`Slette stasjonen ${s.name} og alle målingene? Det kan ikke angres.`)) return;
        await send('DELETE', `api/admin/stations/${encodeURIComponent(s.id)}`);
        await showStations();
      }),
    );
    return tr;
  }));
}

async function showFeeds() {
  const body = $('#feeds tbody');
  const list = await get('api/admin/feeds');
  body.replaceChildren(...list.map((f) => {
    const tr = el('tr');
    const id = cell(tr, f.id);
    id.title = f.url;
    cell(tr, f.station);
    cell(tr, f.format + (f.auth ? ` (${f.auth})` : ''));
    const paused = f.pause_until === -1 || f.pause_until > Date.now() / 1000;
    cell(tr, paused ? 'Pause' : f.enabled ? 'ja' : 'nei');
    cell(tr, !f.period_s ? '–' : f.period_s < 120 ? `${Math.round(f.period_s)} s` : `${Math.round(f.period_s / 60)} min`);
    cell(tr, fmtTime(f.last_obs));
    const st = f.last_status == null && !f.last_error ? '–'
      : `${f.last_error || f.last_status}${f.fails ? ` (${f.fails} feil på rad)` : ''}`;
    cell(tr, st, f.last_error ? 'flag' : '');
    const act = cell(tr, '', 'actions');
    act.append(
      button('Test', async () => {
        status(`Tester ${f.id} …`);
        const r = await send('POST', `api/admin/feeds/${encodeURIComponent(f.id)}/test`);
        const o = r.latest;
        status(r.ok
          ? `${f.id}: ${r.rows} målinger, siste ${o ? `${fmtTime(typeof o.time === 'number' ? o.time : Date.parse(o.time) / 1000)}, vind ${num(o.wind_ms)} m/s, temp ${num(o.temp_c)} °C` : 'ingen'}. Ingenting er lagret.`
          : `${f.id}: ${r.error || 'feil'}.`);
      }),
      button(f.enabled ? 'Slå av' : 'Slå på', async () => {
        if (!f.enabled && !confirm(`Slå på ${f.id}? For private stasjoner bare med ja fra eieren.`)) return;
        await send('POST', `api/admin/feeds/${encodeURIComponent(f.id)}/enabled`, { enabled: !f.enabled });
        await Promise.all([showFeeds(), refreshCollection()]);
      }),
      button('Slett', async () => {
        if (!confirm(`Slette kilden ${f.id}? Målingene blir liggende.`)) return;
        await send('DELETE', `api/admin/feeds/${encodeURIComponent(f.id)}`);
        await Promise.all([showFeeds(), refreshCollection()]);
      }),
    );
    if (paused) {
      for (const b of act.querySelectorAll('button')) b.disabled = true;
    }
    return tr;
  }));
}

function formData(form) {
  const out = {};
  for (const e of form.elements) {
    if (!e.name) continue;
    if (e.type === 'checkbox') out[e.name] = e.checked;
    else if (e.type === 'number') out[e.name] = e.value === '' ? null : Number(e.value);
    else out[e.name] = e.value.trim() || null;
  }
  return out;
}

async function setup() {
  const sel = $('#feed-form select[name=format]');
  for (const f of await get('api/admin/formats')) { const o = el('option', null, f); o.value = f; sel.append(o); }
  // Nøklene som finnes for kildene (tabellen auth_keys i databasen), bare navnene. Verdiene ligger i hemmelighetene.
  const keys = $('#feed-form select[name=auth]');
  try {
    const { keys: names } = await get('api/admin/auth-keys');
    for (const k of Array.isArray(names) ? names : []) { const o = el('option', null, k); o.value = k; keys.append(o); }
  } catch { /* bare «Ingen» */ }
  for (const [form, base] of [['#station-form', 'api/admin/stations/'], ['#feed-form', 'api/admin/feeds/']]) {
    $(form).addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const { id, ...body } = formData(ev.target);
      try {
        await send('PUT', base + encodeURIComponent(id), body);
        status('Lagret.');
        await Promise.all([showStations(), showFeeds(), refreshCollection()]);
      } catch (e) { status(e.message); }
    });
  }
}

async function main() {
  try {
    const me = await get('api/me');
    if (!me.owner) { $('#denied').hidden = false; return; }
    $('#admin').hidden = false;
    refreshCollection = initCollection(showFeeds);
    await Promise.all([showStations(), showFeeds(), setup(), refreshCollection()]);
  } catch (e) {
    // Ikke logget inn: til forsiden, der innloggingen starter
    if (e instanceof HttpError && e.status === 401) { location.replace('./'); return; }
    $('#denied').hidden = false;
    $('#denied').textContent = e.message;
  }
}

if (!ownSiteOnly($('#denied'), 'stasjoner', 'Oppsettet av stasjoner og kilder')) main();
