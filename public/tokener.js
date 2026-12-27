// Tokenene til API-et og MCP (src/tokenapi.js): lage, se og trekke tilbake. Selve tokenet vises bare én gang.

import { $, el, get, send, HttpError, ownSiteOnly } from './lib.js';

const status = (t) => { $('#token-status').textContent = t; };
const date = (ms) => (ms ? new Date(ms).toLocaleDateString('nb-NO', { dateStyle: 'medium' }) : '–');
const when = (ms) => (ms ? new Date(ms).toLocaleString('nb-NO', { dateStyle: 'short', timeStyle: 'short' }) : 'Aldri');

function button(text, onClick) {
  const b = el('button', null, text);
  b.type = 'button';
  b.addEventListener('click', async () => {
    b.disabled = true;
    try { await onClick(); } catch (e) { status(e.message); } finally { b.disabled = false; }
  });
  return b;
}

function row(cells, action) {
  const tr = el('tr');
  for (const c of cells) tr.append(el('td', null, String(c)));
  const td = el('td');
  td.append(action);
  tr.append(td);
  return tr;
}

async function showMine() {
  const { tokens, limits } = await get('api/me/tokens');
  $('#limits').textContent = `Høyst ${limits.per_minute} kall i minuttet og ${limits.daily} i døgnet per token, og høyst ${limits.max_tokens} tokener.`;
  const body = $('#token-list tbody');
  if (!tokens.length) { body.replaceChildren(row(['Ingen ennå', '', '', '', ''], el('span'))); return; }
  body.replaceChildren(...tokens.map((t) => row([`${t.name} (${t.hint})`, date(t.created_at), date(t.expires_at), when(t.last_used), t.calls_today],
    button('Trekk tilbake', async () => {
      if (!confirm(`Trekke tilbake «${t.name}»? Programmer som bruker det, slutter å virke med en gang.`)) return;
      await send('DELETE', `api/me/tokens/${encodeURIComponent(t.id)}`);
      await refresh();
    }))));
}

async function showAll() {
  const { tokens } = await get('api/admin/tokens');
  $('#all-tokens').hidden = false;
  $('#all-list tbody').replaceChildren(...tokens.map((t) => row([t.email, t.name, date(t.expires_at), when(t.last_used), t.calls_today],
    button('Trekk tilbake', async () => {
      if (!confirm(`Trekke tilbake «${t.name}» for ${t.email}?`)) return;
      await send('DELETE', `api/admin/tokens/${encodeURIComponent(t.id)}`);
      await refresh();
    }))));
}

let owner = false;
async function refresh() { await Promise.all([showMine(), owner ? showAll() : null]); }

function example(token = 'wxt_…') {
  $('#mcp-example').textContent = `claude mcp add --transport http wx ${location.origin}/api/mcp --header "Authorization: Bearer ${token}"`;
}

async function main() {
  try {
    const me = await get('api/me');
    owner = !!me.owner;
    $('#tokens').hidden = false;
    $('#mcp-url').textContent = `${location.origin}/api/mcp`;
    example();
    $('#token-form').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const f = ev.target;
      try {
        const t = await send('POST', 'api/me/tokens', { name: f.elements.name.value.trim(), days: Number(f.elements.days.value) });
        $('#new-token').hidden = false;
        $('#new-token-value').textContent = t.token;
        example(t.token);
        f.reset();
        status('');
        await refresh();
      } catch (e) { status(e.message); }
    });
    $('#copy').addEventListener('click', async () => {
      try { await navigator.clipboard.writeText($('#new-token-value').textContent); status('Kopiert.'); } catch { status('Merk og kopier tokenet selv.'); }
    });
    await refresh();
  } catch (e) {
    if (e instanceof HttpError && e.status === 401) { location.replace('./'); return; }
    $('#denied').hidden = false;
    if (!(e instanceof HttpError && e.status === 403)) $('#denied').textContent = e.message;
  }
}

if (!ownSiteOnly($('#denied'), 'tokener', 'Tokener')) main();
