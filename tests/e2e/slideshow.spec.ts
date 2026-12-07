/**
 * Slideshow / exhibition mode (PUB-11), against the built public Worker and
 * the seed data: one slide at a time, Pause/Play, keyboard, moving on to the
 * next item; without JavaScript, plain previous/next links. Also: no cookies,
 * no storage, no inline code, no accessibility violations, kept out of search.
 */
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from './test.ts';
import { PUBLIC } from './helpers.ts';

test('plays one slide at a time; pause, keys and the next item', async ({ page, context }) => {
  const res = await page.goto(`${PUBLIC}/slideshow`);
  expect(res?.status()).toBe(200);
  const active = page.locator('[data-slide].active');
  await expect(active).toHaveCount(1);
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', 'noindex, follow');

  // Pause, then step through by keyboard until the address moves to the next item.
  const pause = page.getByRole('button', { name: 'Pause' });
  await pause.click();
  // The name alone carries the state (no contradictory aria-pressed).
  await expect(page.getByRole('button', { name: 'Play' })).not.toHaveAttribute('aria-pressed');
  for (let k = 0; k < 6 && !page.url().includes('i=1'); k++) {
    await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(150);
  }
  await expect(page).toHaveURL(/[?&]i=1\b/);
  await expect(active).toHaveCount(1);
  await page.keyboard.press('ArrowLeft');
  await expect(active).toHaveCount(1);

  expect(await context.cookies()).toEqual([]);
  expect(await page.evaluate(() => localStorage.length + sessionStorage.length)).toBe(0);
  const inline = await page.evaluate(
    () =>
      document.querySelectorAll(
        'script:not([src]):not([type="application/ld+json"]), style, [style]',
      ).length,
  );
  expect(inline).toBe(0);
  const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag22aa']).analyze();
  expect(axe.violations.map((v) => `${v.id}: ${v.nodes[0]?.html}`)).toEqual([]);
});

test('moves on by itself after the interval', async ({ page }) => {
  await page.clock.install();
  await page.goto(`${PUBLIC}/slideshow`);
  const first = await page
    .locator('[data-slide].active img, [data-slide].active video')
    .first()
    .getAttribute('src');
  await page.clock.runFor(7_000); // default 6 s (Settings)
  await expect
    .poll(async () =>
      page
        .locator('[data-slide].active img, [data-slide].active video')
        .first()
        .getAttribute('src'),
    )
    .not.toBe(first);
});

test.describe('without JavaScript', () => {
  test.use({ javaScriptEnabled: false });
  test('shows the item and links to the next and previous items', async ({ page }) => {
    await page.goto(`${PUBLIC}/slideshow`);
    await expect(page.locator('[data-slide]').first()).toBeVisible();
    await expect(page.getByRole('link', { name: 'Next →' })).toHaveAttribute('href', /[?&]i=1\b/);
    await expect(page.getByRole('button', { name: 'Pause' })).toBeHidden();
  });
});

test('an unknown list answers 404', async ({ request }) => {
  const res = await request.get(`${PUBLIC}/slideshow?q=zzzznothingmatches`);
  expect(res.status()).toBe(404);
});
