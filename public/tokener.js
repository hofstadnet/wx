// API og MCP: hvordan tokenene brukes. Tokenene lages i Konto (konto/tokener), ikke her (src/tokenapi.js).

import { $, ownSiteOnly } from './lib.js';

function main() {
  $('#mcp-url').textContent = `${location.origin}/api/mcp`;
  $('#mcp-example').textContent = `claude mcp add --transport http wx ${location.origin}/api/mcp --header "Authorization: Bearer hn_…"`;
}

if (ownSiteOnly($('#denied'), 'tokener', 'Tokener')) $('#tokens').hidden = true;
else main();
