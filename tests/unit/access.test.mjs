// Innloggingen: JWT fra Access, eier, tilgang via Flylogg, og at alt annet stoppes. Oppdiktede adresser og nøkler.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { accessEmail, userFor } from '../../src/access.js';

const team = 'team.example.invalid', aud = 'aud-test';
const { publicKey, privateKey } = await crypto.subtle.generateKey(
  { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
const jwk = { ...(await crypto.subtle.exportKey('jwk', publicKey)), kid: 'k1' };
globalThis.fetch = async (u) => {
  assert.equal(String(u), `https://${team}/cdn-cgi/access/certs`);
  return Response.json({ keys: [jwk] });
};
const b64 = (b) => Buffer.from(b).toString('base64url');
async function jwt(payload, { kid = 'k1', key = privateKey } = {}) {
  const h = b64(JSON.stringify({ alg: 'RS256', kid })), p = b64(JSON.stringify(payload));
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(`${h}.${p}`));
  return `${h}.${p}.${b64(new Uint8Array(sig))}`;
}
const now = Math.floor(Date.now() / 1000);
const good = (email = 'pilot@example.invalid') => ({ iss: `https://${team}`, aud: [aud], exp: now + 600, email });
const req = (token, host = 'wx.example.invalid') => new Request(`https://${host}/api/v1/stations`, token ? { headers: { 'Cf-Access-Jwt-Assertion': token } } : {});
const env = { ACCESS_TEAM_DOMAIN: team, ACCESS_AUD: aud, OWNER_EMAIL: 'eier@example.invalid' };

test('gyldig JWT gir e-posten, alt annet gir null', async () => {
  assert.equal(await accessEmail(req(await jwt(good('Pilot@Example.invalid'))), env), 'pilot@example.invalid');
  assert.equal(await accessEmail(req(null), env), null, 'uten JWT');
  assert.equal(await accessEmail(req(await jwt({ ...good(), exp: now - 10 })), env), null, 'utløpt');
  assert.equal(await accessEmail(req(await jwt({ ...good(), aud: ['annen'] })), env), null, 'feil mottaker');
  assert.equal(await accessEmail(req(await jwt({ ...good(), iss: 'https://annen.example.invalid' })), env), null, 'feil utsteder');
  const other = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign']);
  assert.equal(await accessEmail(req(await jwt(good(), { key: other.privateKey })), env), null, 'feil signatur');
  const [h, , s] = (await jwt(good())).split('.');
  assert.equal(await accessEmail(req(`${h}.${b64(JSON.stringify(good('eier@example.invalid')))}.${s}`), env), null, 'endret innhold');
  assert.equal(await accessEmail(req(await jwt(good())), { ...env, ACCESS_AUD: '' }), null, 'uten oppsett');
});

test('ACCESS_AUD kan ha flere mottakere skilt med komma', async () => {
  const many = { ...env, ACCESS_AUD: `annen, ${aud}` };
  assert.equal(await accessEmail(req(await jwt(good())), many), 'pilot@example.invalid');
  assert.equal(await accessEmail(req(await jwt({ ...good(), aud: ['tredje'] })), many), null);
  assert.equal(await accessEmail(req(await jwt({ ...good(), aud: [''] })), { ...env, ACCESS_AUD: `${aud},` }), null);
});

test('eier, vanlig bruker via Flylogg, og bruker uten tilgang', async () => {
  const flights = { hasWeatherAccess: async (e) => e === 'pilot@example.invalid' };
  assert.deepEqual(await userFor(req(await jwt(good('eier@example.invalid'))), env), { email: 'eier@example.invalid', owner: true });
  assert.deepEqual(await userFor(req(await jwt(good())), { ...env, FLIGHTS: flights }), { email: 'pilot@example.invalid', owner: false });
  assert.equal(await userFor(req(await jwt(good('fremmed@example.invalid'))), { ...env, FLIGHTS: flights }), null);
  const down = { hasWeatherAccess: async () => { throw new Error('nede'); } };
  assert.deepEqual(await userFor(req(await jwt(good())), { ...env, FLIGHTS: down }), { unavailable: true }, 'Flylogg svarer ikke: tilgangen er ukjent, ikke avslått');
  // Testbrukeren gjelder bare på localhost
  assert.equal(await userFor(req(null), { ...env, DEV_USER: 'eier@example.invalid' }), null);
  assert.equal((await userFor(req(null, 'localhost'), { ...env, DEV_USER: 'eier@example.invalid' })).owner, true);
});

test('Konto avgjør når bindingen finnes, og feil slipper bare inn eieren', async () => {
  const { accessFor, clearKontoCache } = await import('../../src/access.js');
  clearKontoCache();
  let calls = 0;
  const ACCOUNT = { access: async (e, site) => { calls++; assert.equal(site, 'vaeret'); return e === 'vip@example.invalid' ? { ok: true, allowed: true, level: { id: 'vip' }, rights: ['private'] } : { ok: true, allowed: false }; } };
  const env = { OWNER_EMAIL: 'eier@example.invalid', ACCOUNT, FLIGHTS: { hasWeatherAccess: async () => true } };
  const u = await accessFor('VIP@example.invalid', env);
  assert.equal(u.level, 'vip');
  assert.deepEqual(u.rights, ['private']);
  await accessFor('vip@example.invalid', env);
  assert.equal(calls, 1, 'et ja huskes');
  assert.equal(await accessFor('annen@example.invalid', env), null, 'Flylogg spørres ikke lenger');
  const down = { OWNER_EMAIL: 'eier@example.invalid', ACCOUNT: { access: async () => ({ ok: false, allowed: false }) } };
  clearKontoCache();
  assert.equal(await accessFor('vip@example.invalid', down), null);
  await assert.rejects(accessFor('vip@example.invalid', down, { strict: true }));
  assert.equal((await accessFor('eier@example.invalid', down)).owner, true);
});
