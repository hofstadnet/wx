import { test, expect } from './fixtures.mjs';

test('Hent nå gjelder én aktiv rad og sperrer ny henting underveis og etter omlasting', async ({ page, api }) => {
  const base = { enabled: 1, pause_until: 0, kind: 'feeds', manual_at: 0 };
  const rows = [
    { ...base, id: 'a', name: 'Topp' },
    { ...base, id: 'b', name: 'Dal', pause_until: -1 },
    { ...base, id: 'c', name: 'Utsikt', kind: 'cameras' },
  ];
  const writes = [];
  let release;
  const ready = new Promise((resolve) => { release = resolve; });
  const now = () => Math.floor(Date.now() / 1000);
  await page.route('**/api/admin/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/collection')) return route.fulfill({ json: { at: now(), rows } });
    if (!path.endsWith('/collection/now')) return route.fulfill({ json: [] });
    const body = route.request().postDataJSON();
    writes.push(body);
    await ready;
    rows.find((r) => r.id === body.id).manual_at = now() + 600;
    if (body.kind === 'cameras') return route.fulfill({ contentType: 'image/png',
      body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64') });
    return route.fulfill({ json: { result: 'new' } });
  });
  await page.goto('/stasjoner.html');
  const button = page.getByRole('button', { name: 'Hent nå' });
  const row = (name) => page.locator('.fetch-item').filter({ hasText: name }).locator('input');
  await expect(button).toBeDisabled();
  await row('Dal').check();
  await expect(button).toBeDisabled();
  await row('Topp').check();
  await expect(button).toBeDisabled();
  await row('Dal').uncheck();
  await button.click();
  await expect.poll(() => writes.length).toBe(1);
  await expect(button).toBeDisabled();
  await button.dispatchEvent('click');
  release();
  await expect(page.locator('#fetch-msg')).toContainText('Nye målinger lagret');
  await page.reload();
  await row('Topp').check();
  await expect(button).toBeDisabled();
  await expect(page.locator('#fetch-hint')).toContainText('Vent');
  await row('Topp').uncheck();
  await row('Utsikt').check();
  await button.click();
  await expect(page.locator('#fetch-preview')).toBeVisible();
  await expect(page.locator('#fetch-msg')).toContainText('uten arkivering');
  await expect(button).toBeDisabled();
  expect(writes).toEqual([{ kind: 'feeds', id: 'a' }, { kind: 'cameras', id: 'c' }]);
});

test('eieren filtrerer per sted, måler og leverandør og kan pause og gruppere uten å endre naboen', async ({ page, api }) => {
  const base = { enabled: 1, pause_until: 0, kind: 'feeds', name: 'Testtopp', place: 'topp', provider: 'Gruppe A' };
  const rows = [
    { ...base, id: 'a', sensor: 'Vind' },
    { ...base, id: 'b', sensor: 'Reserve', provider: 'Gruppe B' },
    { ...base, id: 'c', name: 'Utsikt', kind: 'cameras' },
    { ...base, id: 'd', name: 'Testdal', place: 'dal' },
  ];
  const writes = [];
  await page.route('**/api/admin/**', async (route) => {
    if (!route.request().url().endsWith('/collection')) return route.fulfill({ json: [] });
    if (route.request().method() === 'GET') return route.fulfill({ json: { at: Math.floor(Date.now()/1000), rows } });
    const { items, seconds, group } = route.request().postDataJSON();
    writes.push(items.map((x) => x.id));
    for (const r of rows.filter((x) => writes.at(-1).includes(x.id))) {
      if (group !== undefined) r.fetch_group = group;
      else r.pause_until = seconds;
    }
    return route.fulfill({ json: { ok: true } });
  });
  page.on('dialog', (d) => d.accept());
  await page.goto('/stasjoner.html');
  const select = (k, v) => page.locator('#fetch-' + k).selectOption(v);
  const all = page.locator('#fetch-all');
  await expect(page.locator('.fetch-item')).toHaveCount(4);
  await select('kind', 'feeds');
  await select('place', 'topp');
  await expect(page.locator('.fetch-item')).toHaveCount(2);
  await all.check();
  await select('provider', 'Gruppe A');
  await expect(all).not.toBeChecked();
  await all.check();
  await page.locator('#fetch-pause').click();
  await expect(page.locator('.fetch-item .held')).toHaveText('På pause');
  expect(writes).toEqual([['a']]);
  await page.locator('#fetch-clear').click();
  await select('place', 'topp');
  await select('provider', 'Gruppe A');
  await all.check();
  await page.locator('#collection summary').click();
  await page.locator('#fetch-label').fill('Mine');
  await page.locator('#fetch-save').click();
  await select('group', 'Mine');
  await expect(page.locator('.fetch-item')).toHaveCount(2);
  await all.check();
  await page.locator('#fetch-pause').click();
  await expect(page.locator('.fetch-item .held')).toHaveCount(2);
  await all.check();
  await page.locator('#fetch-resume').click();
  await expect(page.locator('.fetch-item .held')).toHaveCount(0);
  expect(writes).toEqual([['a'], ['a','c'], ['c'], ['a','c']]);
  expect(await page.locator('#collection').evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true);
});
