// Feil fra drift (31.12.): i vinduet oppå «I dag» på den samlede siden lastes ikke style.css, og «Del bilde» med
// panelet sto som grå standardknapper med et stort svart ikon. Stilene står nå i camera.css, som vinduet laster.
import { test, expect } from './fixtures.mjs';

test.use({ bypassCSP: true });
// Fargene som på den samlede siden: fellespakkens tokens (oppdiktet kopi av variablene, uten skriftene)
const TOKENS = ':root{--surface:#121E27;--surface-2:#17242E;--surface-3:#1E2D38;--ink:#F2F5F7;--text:#DCE3E8;--soft:#9AA8B3;--rule:#2A3A46;--line:#22313C;--primary:#C8F238;--on-primary:#12354A}';

test('webkamera oppå I dag: «Del bilde» og panelet har stilene uten style.css', async ({ page, api }) => {
  await page.goto('/#/liste');
  await page.evaluate(() => { for (const l of document.querySelectorAll('link[rel=stylesheet]')) l.remove(); });
  await page.addStyleTag({ content: TOKENS });
  await page.evaluate(async () => (await import('/overlay.js')).open({ kind: 'images', title: 'Webkamera', index: 0,
    items: [{ id: 'kam-a', label: 'K', station: 'testfjell', timeline: true }] }));
  const dlg = page.locator('dialog.cam-dialog');
  const btn = dlg.locator('.cam-share-btn');
  await expect(btn).toHaveCSS('border-radius', '999px');
  expect((await btn.locator('svg').boundingBox()).width).toBeLessThanOrEqual(20);
  await btn.click();
  await expect(dlg.locator('.snap-status')).toHaveText('Bildet er klart.', { timeout: 15000 });
  await expect(dlg.locator('.snap-acts .chip-btn').first()).toHaveCSS('border-radius', '999px');
  await expect(dlg.locator('.cam-share-panel')).toHaveCSS('border-top-style', 'solid');
});
