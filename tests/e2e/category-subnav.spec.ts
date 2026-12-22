/**
 * A category's subcategories beside its items (D-203, amends PUB-07; owner
 * 2026-12-14): the items start on the first screen. Phones get one row of
 * subcategory chips that scrolls sideways; wide screens a sticky list in a
 * narrow left column. Both are plain links (no script), "All …" first.
 * Needs the seeded data (public-site.spec.ts): Meteorites has one public
 * subcategory, Pallasites.
 */
import AxeBuilder from '@axe-core/playwright';
import type { Locator, Page } from '@playwright/test';
import { expect, test } from './test.ts';
import { PUBLIC, openListToolsOnPhones } from './helpers.ts';

const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

const subnav = (page: Page) => page.getByRole('navigation', { name: 'Subcategories' });

/** Where an element is drawn now, relative to the screen. */
const box = (l: Locator) =>
  l.evaluate((e) => {
    const r = e.getBoundingClientRect();
    return { x: r.x, y: r.y, width: r.width, height: r.height };
  });

async function expectAxeClean(page: Page): Promise<void> {
  await page.waitForLoadState('networkidle');
  const axe = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
  expect(axe.violations.map((v) => `${v.id}: ${v.nodes[0]?.html}`)).toEqual([]);
}

test.describe('phones: one sideways row of chips', () => {
  test.use({ viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true });

  test('the first item and its photo start on the first screen', async ({ page }) => {
    await page.goto(`${PUBLIC}/category/meteorites`);
    const first = page.locator('[data-feed] > article').first();
    expect((await box(first)).y).toBeLessThan(812);
    expect((await box(first.locator('img').first())).y).toBeLessThan(812);
    // No photos above it: the first image on the page is the item's.
    expect(
      await page
        .locator('main img')
        .first()
        .evaluate((i) => i.closest('[data-feed]') !== null),
    ).toBe(true);
  });

  test('the chips are one row of links, "All" first and current', async ({ page }) => {
    await page.goto(`${PUBLIC}/category/meteorites`);
    const nav = subnav(page);
    const chips = nav.getByRole('link');
    await expect(chips).toHaveCount(2);
    await expect(chips.nth(0)).toHaveAccessibleName('All Meteorites 3 items');
    await expect(chips.nth(0)).toHaveAttribute('href', '/category/meteorites');
    await expect(chips.nth(0)).toHaveAttribute('aria-current', 'page');
    await expect(chips.nth(1)).toHaveAccessibleName('Pallasites 1 item');
    await expect(chips.nth(1)).not.toHaveAttribute('aria-current', /.*/);
    // One row: every chip on the same line, the row itself scrolls sideways.
    const tops = await chips.evaluateAll((els) => els.map((e) => e.getBoundingClientRect().top));
    expect(new Set(tops).size).toBe(1);
    expect(await nav.locator('ul').evaluate((ul) => getComputedStyle(ul).overflowX)).toBe('auto');
    // The toggle is still there, inside "Feed · Filter" on phones (D-205).
    await openListToolsOnPhones(page);
    await expect(page.getByRole('link', { name: 'Only items filed directly here' })).toBeVisible();
  });

  test('a chip opens the subcategory, where the row stays with it current', async ({ page }) => {
    await page.goto(`${PUBLIC}/category/meteorites`);
    await subnav(page)
      .getByRole('link', { name: /Pallasites/ })
      .click();
    await expect(page).toHaveURL(/\/category\/pallasites$/);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Pallasites');
    const chips = subnav(page).getByRole('link');
    await expect(chips.nth(0)).toHaveAttribute('href', '/category/meteorites');
    await expect(chips.nth(0)).not.toHaveAttribute('aria-current', /.*/);
    await expect(chips.nth(1)).toHaveAttribute('aria-current', 'page');
    // A category without subcategories has nothing to toggle.
    await expect(page.getByRole('link', { name: 'Only items filed directly here' })).toHaveCount(0);
  });

  test('passes axe', async ({ page }) => {
    await page.goto(`${PUBLIC}/category/meteorites`);
    await expectAxeClean(page);
  });
});

test.describe('wide screens: a sticky list beside the items', () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test('the list sits left of the items and stays in place as you scroll', async ({ page }) => {
    await page.goto(`${PUBLIC}/category/meteorites`);
    const nav = subnav(page);
    const items = page.locator('section[aria-labelledby="items-h"]');
    const navBox = await box(nav);
    const itemsBox = await box(items);
    expect(navBox.x + navBox.width).toBeLessThanOrEqual(itemsBox.x);
    // The items start at the top, beside the list, not below it.
    expect(itemsBox.y).toBeLessThan(navBox.y + navBox.height);
    // The feed keeps its full width (no photo drawn smaller).
    expect((await box(page.locator('[data-feed]'))).width).toBeCloseTo(46 * 17, 0);
    // Links are one per line.
    const tops = await nav
      .getByRole('link')
      .evaluateAll((els) => els.map((e) => e.getBoundingClientRect().top));
    expect(tops[1]).toBeGreaterThan(tops[0] ?? Infinity);
    // Scrolled well down, the list is still at the top of the screen.
    await page.evaluate(() => window.scrollTo(0, 1500));
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(500);
    const after = await box(nav);
    // Just under the bar, which stays too (D-211).
    const bar = await box(page.locator('.site-header'));
    expect(bar.y).toBe(0);
    expect(after.y).toBeGreaterThanOrEqual(bar.height);
    expect(after.y).toBeLessThan(bar.height + 40);
  });

  test('links keep the view, and the keyboard reaches them with a visible focus', async ({
    page,
    browserName,
  }) => {
    await page.goto(`${PUBLIC}/category/meteorites?view=grid`);
    const sub = subnav(page).getByRole('link', { name: /Pallasites/ });
    await expect(sub).toHaveAttribute('href', '/category/pallasites?view=grid');
    await expect(subnav(page).getByRole('link', { name: /All Meteorites/ })).toHaveAttribute(
      'aria-current',
      'page',
    );
    if (browserName === 'webkit') {
      // Safari's Tab skips links unless the visitor turns that on: focus directly there.
      await sub.focus();
    } else {
      // Tab from the heading above until the subcategory link has the focus.
      await page.getByRole('heading', { level: 1 }).click();
      for (let i = 0; i < 10 && !(await sub.evaluate((a) => a === document.activeElement)); i++) {
        await page.keyboard.press('Tab');
      }
      expect(await sub.evaluate((a) => getComputedStyle(a).outlineStyle)).toBe('solid');
    }
    await expect(sub).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/category\/pallasites\?view=grid$/);
  });

  test('grid photos beside the list are never drawn wider than their sizes says', async ({
    page,
  }) => {
    // CARD_SIZES says 16rem (256 px) at this width (lib/photo-sizes.ts).
    await page.goto(`${PUBLIC}/category/meteorites?view=grid`);
    const widths = await page
      .locator('section[aria-labelledby="items-h"] .card img')
      .evaluateAll((imgs) => imgs.map((i) => i.getBoundingClientRect().width));
    expect(widths.length).toBeGreaterThan(0);
    for (const w of widths) expect(w).toBeLessThanOrEqual(256);
  });

  test('passes axe, on the category and on a subcategory', async ({ page }) => {
    await page.goto(`${PUBLIC}/category/meteorites`);
    await expectAxeClean(page);
    await page.goto(`${PUBLIC}/category/pallasites?view=grid`);
    await expectAxeClean(page);
  });
});
