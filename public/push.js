// Varsel kvelden før når en favoritt kan passe i morgen (src/fitalert.js, beslutning 0021 og 0022), på Flyvær.
//
// - Valget (wx.fitAlert) følger personen mellom enheter gjennom Konto (sync.js). Varslene i nettleseren gjelder hver
//   enhet for seg: denne enheten abonnerer når valget slås på her, og sier fra om den ikke kan.
// - Varselet er tomt. Push-tjenesten til nettleseren får ingen tekst, og service workeren henter den fra Været.
// - Egne grenser for vind og kast (bare strengere enn regelen) står i samme valg og gjelder både varsel og e-post.
// - Eieren får i tillegg e-post.
// - Nøkkelen kan byttes på serveren; da abonnerer enheten på nytt med den nye.

import { $, get, send } from './lib.js';
import { prefChanged } from './sync.js';

const KEY = 'wx.fitAlert';
let me = null;

const read = () => { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; } };
export const readOn = () => read().on === true;
/** Lagrer valget og grensene (undefined = regelen) og sender dem til Konto. */
function write(patch) {
  const v = { ...read(), ...patch };
  try { localStorage.setItem(KEY, JSON.stringify({ on: v.on === true, wind: v.wind, gust: v.gust })); } catch { /* privat modus */ }
  prefChanged('fitAlert');
}
const writeOn = (on) => write({ on });

/** Valgene for grensene: «Som regelen» og strengere verdier (src/fitalert.js LIMIT_RANGE). */
export const LIMIT_CHOICES = { wind: [5, 4, 3, 2], gust: [9, 8, 7, 6, 5, 4] };
function fillLimits() {
  const v = read();
  for (const k of ['wind', 'gust']) {
    const sel = $(`#ol-alert-${k}`);
    if (!sel) continue;
    if (!sel.options.length) {
      sel.append(new Option('Som regelen', ''));
      for (const n of LIMIT_CHOICES[k]) sel.append(new Option(`Høyst ${n} m/s`, String(n)));
    }
    sel.value = Number.isInteger(v[k]) && LIMIT_CHOICES[k].includes(v[k]) ? String(v[k]) : '';
  }
  const lim = $('#ol-alert-limits');
  if (lim) lim.hidden = !readOn();
}

export const pushSupported = (w = globalThis) => !!(w.navigator?.serviceWorker && w.PushManager && w.Notification);

/** base64url til bytes (applicationServerKey). */
export function keyBytes(b64) {
  const s = atob(b64.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((b64.length + 3) % 4));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
}
const sameKey = (a, b) => !!a && a.byteLength === b.byteLength && new Uint8Array(a).every((x, i) => x === b[i]);

/** Trusted Types: bare sw.js kan registreres (policyen «sw» i public/_headers). Én policy per side. */
let policy;
function swUrl() {
  if (!window.trustedTypes) return 'sw.js';
  policy ||= window.trustedTypes.createPolicy('sw', { createScriptURL: (u) => { if (u !== 'sw.js') throw new TypeError('ukjent'); return u; } });
  return policy.createScriptURL('sw.js');
}

async function registration() {
  const reg = await navigator.serviceWorker.getRegistration() || await navigator.serviceWorker.register(swUrl());
  await navigator.serviceWorker.ready;
  return reg;
}

/** Abonnementet på denne enheten, eller null. */
async function current() {
  if (!pushSupported()) return null;
  const reg = await navigator.serviceWorker.getRegistration();
  return reg ? reg.pushManager.getSubscription() : null;
}

/** Abonnerer denne enheten (spør om lov første gang) og sender adressen til Været. Gir true når det gikk. */
export async function subscribe() {
  if (!pushSupported()) return false;
  if (Notification.permission === 'denied') return false;
  if (Notification.permission !== 'granted' && (await Notification.requestPermission()) !== 'granted') return false;
  const reg = await registration();
  const key = keyBytes((await get('api/push')).key);
  let sub = await reg.pushManager.getSubscription();
  if (sub && !sameKey(sub.options?.applicationServerKey, key)) { await sub.unsubscribe().catch(() => {}); sub = null; }
  sub ||= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  await send('PUT', 'api/push', { endpoint: sub.endpoint });
  return true;
}

export async function unsubscribe() {
  const sub = await current().catch(() => null);
  if (!sub) return;
  await send('DELETE', 'api/push', { endpoint: sub.endpoint }).catch(() => {});
  await sub.unsubscribe().catch(() => {});
}

/** Teksten om denne enheten under valget. */
export function deviceText({ on, supported, permission, subscribed, owner }) {
  const mail = owner ? ' Du får også e-post.' : '';
  if (!on) return 'Kl. 18 når en favorittstasjon ved et startsted kan passe i minst tre timer på rad i morgen, med samme vurdering som «Kan det passe nå?».';
  if (!supported) return `Denne nettleseren kan ikke vise varsler. På iPhone og iPad: legg Været på Hjem-skjermen og åpne det derfra.${mail}`;
  if (permission === 'denied') return `Varsler er sperret for Været i innstillingene til nettleseren.${mail}`;
  if (subscribed) return `Denne enheten får varsel kl. 18 når en favoritt kan passe i morgen.${mail}`;
  return `Denne enheten får ikke varsler ennå.${mail}`;
}

let stateCb = () => {};
async function show() {
  fillLimits();
  const on = readOn(), supported = pushSupported(), sub = on && supported ? await current().catch(() => null) : null;
  $('#ol-alert-on').checked = on;
  $('#ol-alert-note').textContent = deviceText({ on, supported, permission: supported ? Notification.permission : null, subscribed: !!sub, owner: !!me?.owner });
  $('#ol-alert-here').hidden = !(on && supported && !sub && Notification.permission !== 'denied');
  stateCb(on);
  return sub;
}

async function turnOn() {
  writeOn(true);
  try { await subscribe(); } catch { /* teksten sier fra */ }
  await show();
}

/**
 * Kalles når valget kan ha endret seg på en annen enhet eller i Konto › Innstillinger › Varsler (sync.js). Er det slått
 * av der, sier denne enheten opp abonnementet, som når det slås av her.
 */
export async function alertChanged() {
  if (!me) return;
  await show();
  if (!readOn()) await unsubscribe();
}

/**
 * onMe får svaret fra api/me, så siden slipper å hente det to ganger. onReady kalles når varselet kan brukes (standard:
 * boksen vises). Flyvær viser i stedet bjella, som åpner boksen, og får vite om varselet er på.
 */
export function setupAlert({ onMe = () => {}, onReady = (box) => { box.hidden = false; }, onState = () => {} } = {}) {
  const box = $('#ol-alert');
  get('api/me').then(async (m) => {
    onMe(m);
    if (!box) return;
    me = m;
    stateCb = onState;
    onReady(box);
    $('#ol-alert-on').addEventListener('change', async (e) => {
      if (e.target.checked) await turnOn();
      else { writeOn(false); await unsubscribe(); await show(); }
    });
    $('#ol-alert-here').addEventListener('click', turnOn);
    for (const k of ['wind', 'gust']) {
      $(`#ol-alert-${k}`)?.addEventListener('change', (e) => write({ [k]: e.target.value ? Number(e.target.value) : undefined }));
    }
    const sub = await show();
    // Abonnementet sendes på nytt ved hvert besøk, så det står riktig også etter en ny nøkkel eller en ny adresse.
    // Slått av et annet sted: enheten sier opp abonnementet.
    if (sub && readOn()) subscribe().catch(() => {});
    else if (!readOn()) unsubscribe().catch(() => {});
  }).catch(() => {});
}
