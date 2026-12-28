// Feil som er funnet i drift eller i vurderingene, så de ikke kommer tilbake. Bare oppdiktede data (fixtures.mjs).
import { test, expect, stations } from './fixtures.mjs';

/** Zoomer inn til luftrommet er tegnet, og venter til det står stille. Kartet tegner sonene på nytt 250 ms etter at det
 *  har stoppet (moveend), og kan hente igjen, så et omriss målt for tidlig kan være byttet ut når testen trykker. */
async function zoomToZones(page) {
  for (let i = 0; i < 6 && (await page.locator('path.as-zone').count()) === 0; i++) {
    await page.getByRole('button', { name: 'Zoom inn' }).click();
    await page.waitForTimeout(400);
  }
  let last = null;
  await expect.poll(async () => {
    const b = await page.locator('path.as-zone').first().boundingBox(), k = JSON.stringify(b), same = !!b && k === last;
    last = k;
    return same;
  }, { intervals: [400], timeout: 10000 }).toBe(true);
}

test('DBG ukjent dekning sies fra om, og et område som feilet, spørres om igjen', async ({ page, api }) => {
  api.set({ airspace: { ...api.state.airspace, coverage: 'unknown', zones: [] } });
  await page.addInitScript(() => localStorage.setItem('wx.airspace', 'true'));
  let failNext = true;
  await page.route('**/api/v1/airspace?*', (r) => { if (failNext) { failNext = false; return r.fulfill({ status: 503, json: { error: 'nede' } }); } return r.fallback(); });
  page.on('request', (q) => { if (q.url().includes('/api/v1/airspace')) console.log('REQ', Date.now() % 100000, q.url().split('?')[1]); });
  page.on('console', (m) => console.log('CON', m.text()));
  await page.goto('/#/kart');
  await expect(page.locator('.mk').first()).toBeVisible();
  for (let i = 0; i < 6 && !(await page.locator('#as-note').textContent()).includes('mangler nå'); i++) {
    console.log('NOTE', i, (await page.locator('#as-note').textContent()).slice(0,60));
    await page.getByRole('button', { name: 'Zoom inn' }).click();
    await page.waitForTimeout(400);
  }
  console.log('NOTE end', (await page.locator('#as-note').textContent()).slice(0,60));
  await expect(page.locator('#as-note')).toContainText('Luftrommet mangler nå');
  // Samme utsnitt igjen etter at kartet er flyttet litt fram og tilbake
  await page.getByRole('button', { name: 'Zoom ut' }).click();
  await page.waitForTimeout(400);
  await page.getByRole('button', { name: 'Zoom inn' }).click();
  await expect(page.locator('#as-note')).toContainText('Dekningen er ukjent her, så soner kan mangle.');
});
