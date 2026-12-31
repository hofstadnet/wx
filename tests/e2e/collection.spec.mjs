// Henting på styringssiden: ett kort per leverandør med samlet bryter, og hver stasjon, hvert kamera og hver henting
// for seg. Oppdiktede leverandører, stasjoner og kameraer.
import { test, expect } from './fixtures.mjs';

const now = () => Math.floor(Date.now() / 1000);
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');

function fake() {
  const feed = (id, station, source, o = {}) => ({ kind: 'feeds', id, station, name: null, source, provider: source, enabled: 1, pause_until: 0, manual_at: 0, ...o });
  const cam = (id, name, o = {}) => ({ kind: 'cameras', id, name, station: null, source: null, enabled: 1, pause_until: 0, manual_at: 0, ...o });
  const st = (id, name, o = {}) => ({ id, name, kind: 'official', source: null, place: null, area: null, pause_until: 0, own: 0, ...o });
  return {
    sources: [{ id: 'kilde-a', label: 'Kilde A', local: 1, sort: 1 }, { id: 'kilde-b', label: 'Kilde B', local: 0, sort: 2 }],
    rows: [
      feed('mast-1-naa', 'mast-1', null), feed('mast-1-time', 'mast-1', null), feed('mast-2-naa', 'mast-2', null),
      cam('kam-1', 'Testmasten mot nord', { place: 'sted-1' }), cam('kam-2', 'Testmasten mot sør', { place: 'sted-1' }),
      feed('ka-alle', '*', 'kilde-a'), feed('ka-5-live', 'ka-5', 'kilde-a'),
      feed('kb-1', '*', 'kilde-b'), feed('kb-2', '*', 'kilde-b'), feed('kb-gammel', '*', 'kilde-b', { enabled: 0 }),
      cam('vei-1', 'Testveien', { source: 'kilde-b' }),
    ],
    stations: [
      st('mast-1', 'Testmasten (Måler A)', { kind: 'private', place: 'sted-1', own: 1 }),
      st('mast-2', 'Testmasten (Måler B)', { kind: 'private', place: 'sted-1', own: 1 }),
      st('mast-3', 'Testhytta', { kind: 'private' }),
      ...Array.from({ length: 50 }, (_, i) => st('ka-' + i, 'Testtopp ' + String(i).padStart(2, '0'), { source: 'kilde-a', own: i === 5 ? 1 : 0 })),
      ...Array.from({ length: 12 }, (_, i) => st('kb-st-' + i, 'Teststasjon B' + i, { source: 'kilde-b' })),
    ],
  };
}

async function setup(page) {
  const data = fake(), writes = [], manual = [];
  await page.route('**/api/admin/**', async (route) => {
    const req = route.request(), path = new URL(req.url()).pathname;
    if (path.endsWith('/collection') && req.method() === 'GET') return route.fulfill({ json: { at: now(), ...data } });
    if (path.endsWith('/collection')) {
      const { items, seconds } = req.postDataJSON();
      writes.push({ seconds, items: items.map((x) => x.kind[0] + ':' + x.id).sort() });
      for (const { kind, id } of items) {
        const list = kind === 'stations' ? data.stations : data.rows;
        const r = list.find((x) => x.id === id && (kind === 'stations' || x.kind === kind));
        r.pause_until = seconds > 0 ? now() + seconds : seconds;
      }
      return route.fulfill({ json: { ok: true } });
    }
    if (path.endsWith('/collection/now')) {
      const body = req.postDataJSON();
      manual.push(body.kind[0] + ':' + body.id);
      data.rows.find((r) => r.id === body.id).manual_at = now() + 600;
      if (body.kind === 'cameras') return route.fulfill({ contentType: 'image/png', body: PNG });
      return route.fulfill({ json: { result: 'new' } });
    }
    return route.fulfill({ json: [] });
  });
  page.on('dialog', (d) => d.accept());
  await page.goto('/stasjoner.html');
  await expect(page.locator('.src-card')).toHaveCount(3);
  return { data, writes, manual };
}
const card = (page, name) => page.locator('.src-card').filter({ has: page.getByRole('heading', { name, exact: true }) });

test('egne stasjoner og lokale leverandører er åpne, og stedet samler stasjonene og kameraene', async ({ page, api }) => {
  await setup(page);
  const own = card(page, 'Egne stasjoner og kameraer');
  await expect(own.locator('details')).toHaveAttribute('open', '');
  await expect(card(page, 'Kilde A').locator('details')).toHaveAttribute('open', '');
  await expect(card(page, 'Kilde B').locator('details')).not.toHaveAttribute('open', '');
  const place = own.locator('.hl-place');
  await expect(place.locator('.hl-place-head strong')).toHaveText('Testmasten');
  await expect(place.locator('.it')).toHaveCount(6);
  await expect(place.getByRole('switch', { name: 'Hent bilder fra Testmasten mot nord' })).toBeVisible();
  await expect(own.getByRole('switch', { name: 'Hent Testhytta' })).toBeChecked();
  await expect(card(page, 'Kilde A').locator('.src-body > .it-wrap')).toHaveCount(40);
  await card(page, 'Kilde A').getByRole('button', { name: /Vis flere/ }).click();
  await expect(card(page, 'Kilde A').locator('.src-body > .it-wrap')).toHaveCount(50);
  expect(await page.locator('#collection').evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true);
});

test('samlet bryter, sted, én stasjon og alle treff sender bare det som endres', async ({ page, api }) => {
  const { writes } = await setup(page);
  const b = card(page, 'Kilde B');
  await b.getByRole('switch', { name: 'Hent alt fra Kilde B' }).click();
  await expect(b.locator('.hl-pill')).toHaveText('Av');
  await expect(b).toHaveClass(/is-off/);
  await expect.poll(() => writes.at(-1)).toEqual({ seconds: -1, items: ['c:vei-1', 'f:kb-1', 'f:kb-2'] });

  const own = card(page, 'Egne stasjoner og kameraer');
  await page.locator('#fetch-time').selectOption('86400');
  await own.getByRole('switch', { name: 'Hent alt på Testmasten' }).click();
  await expect.poll(() => writes.at(-1)).toEqual({ seconds: 86400, items: ['c:kam-1', 'c:kam-2', 's:mast-1', 's:mast-2'] });
  await expect(own.getByRole('switch', { name: 'Hent Testmasten (Måler A)' })).not.toBeChecked();
  await own.getByRole('switch', { name: 'Hent bilder fra Testmasten mot sør' }).click();
  await expect.poll(() => writes.at(-1)).toEqual({ seconds: 0, items: ['c:kam-2'] });

  const a = card(page, 'Kilde A');
  await a.getByRole('searchbox', { name: 'Søk i Kilde A' }).fill('Testtopp 1');
  await expect(a.locator('.src-body > .it-wrap')).toHaveCount(10);
  await expect(a.locator('.src-bulk .quiet')).toHaveText('Treff: 10 stasjoner');
  await a.getByRole('button', { name: 'Slå av alle treff' }).click();
  await expect.poll(() => writes.at(-1)?.items).toHaveLength(10);
  await expect(a.locator('.src-note')).toHaveText('10 stasjoner er slått av hver for seg.');
  await expect(a.getByRole('switch', { name: 'Hent alt fra Kilde A' })).toBeChecked();
  await a.getByRole('switch', { name: 'Hent Testtopp 10' }).click();
  await expect.poll(() => writes.at(-1)).toEqual({ seconds: 0, items: ['s:ka-10'] });
});

test('søket øverst viser bare kortene med treff, og Hent nå gjelder én henting med ventetid', async ({ page, api }) => {
  const { manual } = await setup(page);
  await page.locator('#fetch-search').fill('Testveien');
  await expect(page.locator('.src-card')).toHaveCount(1);
  const b = card(page, 'Kilde B');
  await expect(b.locator('details')).toHaveAttribute('open', '');
  const now = b.locator('.it').filter({ hasText: 'Testveien' }).getByRole('button', { name: 'Hent nå' });
  await now.click();
  await expect(page.locator('#fetch-preview')).toBeVisible();
  await expect(page.locator('#fetch-msg')).toContainText('uten arkivering');
  await expect(b.locator('.it').filter({ hasText: 'Testveien' }).getByRole('button', { name: 'Hent nå' })).toBeDisabled();
  await page.locator('#fetch-search').fill('Måler A');
  const own = card(page, 'Egne stasjoner og kameraer');
  const feeds = own.locator('.it-feeds .it');
  await expect(feeds).toHaveCount(2);
  await feeds.filter({ hasText: 'mast-1-time' }).getByRole('button', { name: 'Hent nå' }).click();
  await expect(page.locator('#fetch-msg')).toContainText('Nye målinger lagret');
  expect(manual).toEqual(['c:vei-1', 'f:mast-1-time']);
  await page.locator('#fetch-search').fill('finnes ikke');
  await expect(page.locator('.src-card')).toHaveCount(0);
  await expect(page.locator('#fetch-groups')).toContainText('Ingen treff');
});

test('stedet gjelder alt på stedet også når søket skjuler noe, og bekreftelsen teller det som endres', async ({ page, api }) => {
  const { writes } = await setup(page);
  const asked = [];
  page.removeAllListeners('dialog');
  page.on('dialog', (d) => { asked.push(d.message()); d.accept(); });
  await page.locator('#fetch-search').fill('Måler A');
  const own = card(page, 'Egne stasjoner og kameraer');
  await expect(own.locator('.hl-place-head .quiet')).toHaveText('2 stasjoner og 2 kameraer (3 skjult av søket)');
  await page.locator('#fetch-time').selectOption('21600');
  await own.getByRole('switch', { name: 'Hent alt på Testmasten' }).click();
  await expect.poll(() => writes.at(-1)).toEqual({ seconds: 21600, items: ['c:kam-1', 'c:kam-2', 's:mast-1', 's:mast-2'] });
  expect(asked.at(-1)).toContain('Sett 2 stasjoner og 2 kameraer på pause i 6 timer?');
  // Alle treff tar med de felles hentingene som står i kortet
  await page.locator('#fetch-search').fill('');
  const b = card(page, 'Kilde B');
  await b.locator('summary').click();
  await expect(b.locator('.src-bulk .quiet')).toHaveText('Alle: 12 stasjoner, 1 kamera og 2 hentinger');
  await b.getByRole('button', { name: 'Slå av alle treff' }).click();
  await expect.poll(() => writes.at(-1)?.items).toHaveLength(15);
  expect(asked.at(-1)).toContain('Sett 12 stasjoner, 1 kamera og 2 hentinger på pause');
  expect(asked.at(-1)).toContain('2 felles hentinger gjelder mange stasjoner.');
});
