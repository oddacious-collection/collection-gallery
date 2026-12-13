/**
 * The busy page (Train 8, interface I-2): what a visitor sees when the site
 * can't answer right now. 503, never cached, noindex, no Retry-After, nothing
 * about limits or durations (D-103), the usual security headers, no cookies,
 * no beacon (a busy site isn't asked to count visits to its busy page), and
 * accessible (NFR-03).
 *
 * NOTE for lane A (Train 8): once the pipeline answers an OUTSIDE request for
 * /busy with the ordinary 404 (I-2), this spec reaches the page through
 * whatever internal path the pipeline offers, or checks the 404 instead.
 */
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from './test.ts';
import { PUBLIC, expectNoCookies, expectSecurityHeaders } from './helpers.ts';

test.describe('busy page (I-2)', () => {
  test('503, not cached, says nothing about limits or how long', async ({ request }) => {
    const res = await request.get(`${PUBLIC}/busy`);
    expect(res.status()).toBe(503);
    expect(res.headers()['cache-control']).toBe('no-store');
    expect(res.headers()['retry-after']).toBeUndefined();
    // The log rule is for the security log only; the pipeline takes it off.
    expect(res.headers()['x-cg-rule']).toBeUndefined();
    expectSecurityHeaders(res, 'public');
    expectNoCookies(res);
    const html = await res.text();
    expect(html).toContain('very busy right now');
    expect(html).toContain('<meta name="robots" content="noindex, follow">');
    // The words a visitor reads (tags removed: `<h1>` has a digit in it).
    const words = (/<main[^>]*>([\s\S]*)<\/main>/.exec(html)?.[1] ?? '').replace(/<[^>]*>/g, ' ');
    expect(words).toContain('Please try again in a little while.');
    expect(words).not.toMatch(/limit|rate|second|minute|hour|\d/i);
  });

  test('accessible, and sends no beacon', async ({ page }) => {
    const beacons: string[] = [];
    page.on('request', (r) => {
      if (new URL(r.url()).pathname === '/beacon') beacons.push(r.url());
    });
    await page.goto(`${PUBLIC}/busy`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Very busy right now');
    await expect(page.getByRole('status')).toContainText('Please try again in a little while.');
    expect(await page.locator('script[src]').count()).toBe(0);
    const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
    expect(axe.violations).toEqual([]);
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    expect(beacons).toEqual([]);
  });
});
