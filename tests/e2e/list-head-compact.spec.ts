/**
 * A list's header on phones (D-205, owner 2026-12-14, option B; Surprise me
 * moved to the bar and the slideshow went, D-213): the count shares a row with one "Feed ·
 * Filter" button, which holds the view switch, Newest | Oldest (home), the
 * category toggle and the filters. So the first photo starts higher on
 * home, category and search pages. Computers keep every control in view.
 *
 * Measured locally before the change (first photo's top, CSS px): home 604,
 * category 716 (375 × 812) / 686 (393 × 852), search 690. After: home 440,
 * category 503, search 539. The limits leave room for other fonts: CI's
 * Linux WebKit draws wider text, which wraps a row (home 525 at 375 px wide,
 * header-to-photo up to 184), and still sit well inside the old values.
 * Needs the seeded data (public-site.spec.ts).
 */
import AxeBuilder from '@axe-core/playwright';
import type { Locator, Page } from '@playwright/test';
import { expect, test } from './test.ts';
import { PUBLIC } from './helpers.ts';

const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

/** Where an element is drawn, from the top of the page. */
const box = (l: Locator) =>
  l.evaluate((e) => {
    const r = e.getBoundingClientRect();
    return { x: r.x, y: r.y + window.scrollY, width: r.width, height: r.height };
  });

const firstPhoto = (page: Page) =>
  page.locator('[data-feed] img, .card-grid img, .card-list img').first();
const button = (page: Page) => page.locator('.list-head > .filter-panel > summary');

async function expectAxeClean(page: Page): Promise<void> {
  await page.waitForLoadState('networkidle');
  const axe = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
  expect(axe.violations.map((v) => `${v.id}: ${v.nodes[0]?.html}`)).toEqual([]);
}

async function expectTapTarget(l: Locator): Promise<void> {
  const b = await box(l);
  expect(b.height, await l.innerText()).toBeGreaterThanOrEqual(44);
  expect(b.width, await l.innerText()).toBeGreaterThanOrEqual(44);
}

// The first photo's top must be at most this far down the page.
const LIMITS = [
  { path: '/', top: 440 } /* about 296 since D-213 */,
  { path: '/category/meteorites', top: 620 },
  { path: '/search?q=meteorite', top: 630 },
];

for (const size of [
  { width: 375, height: 812 }, // iPhone mini, X, 11 Pro: the smallest in use
  { width: 393, height: 852 }, // iPhone 14, 15, 16: the most common
]) {
  test.describe(`phones, ${size.width} × ${size.height}`, () => {
    test.use({ viewport: size, isMobile: true, hasTouch: true });

    for (const { path, top } of LIMITS) {
      test(`${path}: the first photo starts higher, under a short header`, async ({ page }) => {
        await page.goto(`${PUBLIC}${path}`);
        const photo = await box(firstPhoto(page));
        expect(photo.y).toBeLessThan(top);
        // From the header's first row to the photo (it was 228–328 px).
        const head = await box(page.locator('.list-head'));
        expect(photo.y - head.y).toBeLessThan(200);
        // Nothing needs sideways scrolling.
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(size.width);
      });
    }

    test('one button holds the view, the toggle and the filters', async ({ page }) => {
      await page.goto(`${PUBLIC}/category/meteorites`);
      const summary = button(page);
      await expect(summary).toHaveAccessibleName('Feed · Filter');
      // In view, a 44 px target.
      await expect(summary).toBeVisible();
      await expectTapTarget(summary);
      // The button sits on the count's row, right of it, without covering it.
      const count = await box(page.locator('.list-count'));
      const b = await box(summary);
      expect(Math.abs(b.y - count.y)).toBeLessThan(2);
      const text = await page.locator('.list-count').evaluate((h) => {
        const r = document.createRange();
        r.selectNodeContents(h);
        return Math.max(...[...r.getClientRects()].map((x) => x.right));
      });
      expect(text).toBeLessThanOrEqual(b.x);
      // Closed: no view switch or toggle anywhere a visitor or screen reader meets it.
      await expect(page.getByRole('navigation', { name: 'View' })).toHaveCount(0);
      await expect(page.getByRole('link', { name: 'Only items filed directly here' })).toHaveCount(
        0,
      );

      await summary.click();
      const view = page.getByRole('navigation', { name: 'View' });
      await expect(view).toHaveCount(1);
      await expect(view.getByRole('link')).toHaveText(['Feed', 'Grid', 'List', 'Masonry']);
      await expect(view.getByRole('link', { name: 'Feed' })).toHaveAttribute(
        'aria-current',
        'page',
      );
      const toggle = page.getByRole('link', { name: 'Only items filed directly here' });
      await expect(toggle).toHaveCount(1);
      for (const l of [...(await view.getByRole('link').all()), toggle]) await expectTapTarget(l);
      // The open panel starts below the count's row; the button stays put.
      expect((await box(summary)).y).toBe(b.y);
      expect((await box(page.locator('.fp-body'))).y).toBeGreaterThan(count.y + count.height);
      await expect(page.getByRole('button', { name: 'Show', exact: true })).toBeVisible();
    });

    test('a two-digit count still fits on two lines beside the button', async ({ page }) => {
      await page.goto(`${PUBLIC}/category/meteorites`);
      await page.evaluate(() => document.fonts.ready);
      const lines = await page.locator('.list-count').evaluate((h) => {
        h.textContent = '90 items, including subcategories';
        const r = document.createRange();
        r.selectNodeContents(h);
        return new Set([...r.getClientRects()].map((x) => Math.round(x.top))).size;
      });
      expect(lines).toBeLessThanOrEqual(2);
      const count = await box(page.locator('.list-count'));
      expect(Math.abs((await box(button(page))).y - count.y)).toBeLessThan(2);
    });

    test('the keyboard opens it and reaches the view switch', async ({ page, browserName }) => {
      await page.goto(`${PUBLIC}/category/meteorites`);
      const summary = button(page);
      await summary.focus();
      await page.keyboard.press('Enter');
      await expect(page.locator('.list-head > .filter-panel')).toHaveAttribute('open', '');
      const grid = page.getByRole('navigation', { name: 'View' }).getByRole('link', {
        name: 'Grid',
      });
      if (browserName === 'webkit') {
        // Safari's Tab skips links unless the visitor turns that on: focus directly there.
        await grid.focus();
      } else {
        await page.keyboard.press('Tab');
        await expect(page.getByRole('link', { name: 'Feed' })).toBeFocused();
        await page.keyboard.press('Tab');
      }
      await expect(grid).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(page).toHaveURL(/\/category\/meteorites\?view=grid$/);
      await expect(button(page)).toHaveAccessibleName('Grid · Filter');
    });

    test('home: Newest | Oldest are inside; with filters on, the button says so', async ({
      page,
    }) => {
      await page.goto(`${PUBLIC}/?view=masonry&tag=iron`);
      const summary = button(page);
      // A dot on screen; the words for screen readers.
      await expect(summary).toHaveAccessibleName('Masonry · Filter (on)');
      expect(
        await summary.evaluate((s) => getComputedStyle(s, '::before').backgroundColor),
      ).not.toBe('rgba(0, 0, 0, 0)');
      // Filters on: the panel is open, with Newest | Oldest above the filters.
      const order = page.getByRole('navigation', { name: 'Order' });
      await expect(order.getByRole('link', { name: 'Oldest' })).toHaveAttribute(
        'href',
        '/?tag=iron&view=masonry&sort=oldest',
      );
      await expectTapTarget(order.getByRole('link', { name: 'Oldest' }));
    });

    for (const path of ['/', '/category/meteorites', '/search?q=meteorite']) {
      test(`${path} passes axe, closed and open`, async ({ page }) => {
        await page.goto(`${PUBLIC}${path}`);
        await expectAxeClean(page);
        await button(page).click();
        await expectAxeClean(page);
      });
    }
  });
}

test.describe('computers: every control in view, as before', () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test('the view switch, toggle and "Filter and sort" are where they were', async ({ page }) => {
    await page.goto(`${PUBLIC}/category/meteorites`);
    await expect(button(page)).toHaveAccessibleName('Filter and sort');
    const view = page.getByRole('navigation', { name: 'View' });
    await expect(view).toBeVisible();
    await expect(page.getByRole('link', { name: 'Only items filed directly here' })).toBeVisible();
    // The view switch is in the header row, above the closed filter panel.
    const panel = await box(page.locator('.list-head > .filter-panel'));
    expect((await box(view)).y + (await box(view)).height).toBeLessThan(panel.y);
    expect(panel.width).toBeGreaterThan(800);
    await page.goto(`${PUBLIC}/`);
    await expect(page.getByRole('navigation', { name: 'Order' })).toBeVisible();
    await page.goto(`${PUBLIC}/?tag=iron`);
    await expect(button(page)).toHaveAccessibleName('Filter and sort (on)');
  });
});
