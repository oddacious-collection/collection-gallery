/**
 * The main photo loads fast on phones (NFR-01, Train 5 lane J):
 * - each page's first photos on screen load at once with priority, and
 *   photos further down don't (they would take the bandwidth);
 * - `sizes` makes phones fetch a right-sized file: about 1.6–2× sharpness,
 *   not 3× (lib/photo-sizes.ts), while wider screens are unchanged.
 * Needs the seeded data (public-site.spec.ts).
 */
import type { Browser, Page } from '@playwright/test';
import { CAROUSEL_SIZES, CARD_SIZES } from '../../apps/public/src/lib/photo-sizes.ts';
import { expect, test } from './test.ts';
import { PUBLIC } from './helpers.ts';

const prioritized = (page: Page, scope: string) =>
  page.locator(`${scope} img[loading="eager"][fetchpriority="high"]`);

test.describe('first photo priority', () => {
  test('a category with subcategories: the feed photo is the first image (D-203)', async ({
    page,
  }) => {
    await page.goto(`${PUBLIC}/category/meteorites`);
    // The subcategory list has no photos, so the first item's photo comes first.
    await expect(page.locator('nav.subnav')).toBeVisible();
    await expect(page.locator('nav.subnav img')).toHaveCount(0);
    await expect(prioritized(page, '[data-feed]')).toHaveCount(1);
    const first = page.locator('main img').first();
    await expect(first).toHaveAttribute('fetchpriority', 'high');
    expect(await first.evaluate((img) => img.closest('[data-feed]') !== null)).toBe(true);
    await expect(page.locator('img[fetchpriority="high"]')).toHaveCount(1);
  });

  test('a category with subcategories, as a grid: the first item cards are prioritized', async ({
    page,
  }) => {
    await page.goto(`${PUBLIC}/category/meteorites?view=grid`);
    await expect(prioritized(page, 'section[aria-labelledby="items-h"]').first()).toBeVisible();
    await expect(page.locator('main img').first()).toHaveAttribute('fetchpriority', 'high');
  });

  test('a category without subcategories: the feed photo first', async ({ page }) => {
    await page.goto(`${PUBLIC}/category/pallasites`);
    await expect(prioritized(page, '[data-feed]')).toHaveCount(1);
    await expect(page.locator('[data-feed] img').first()).toHaveAttribute('sizes', CAROUSEL_SIZES);
  });

  test('an item page: only its first photo is prioritized', async ({ page }) => {
    await page.goto(`${PUBLIC}/item/seymchan-pallasite-slice`);
    const first = page.locator('.carousel img').first();
    await expect(first).toHaveAttribute('fetchpriority', 'high');
    await expect(first).toHaveAttribute('sizes', CAROUSEL_SIZES);
    await expect(page.locator('img[fetchpriority="high"]')).toHaveCount(1);
  });
});

test.describe('feed controls are crawlable (Lighthouse crawlable-anchors)', () => {
  test('no link without an href; a swapped-in link has its rel and name', async ({ page }) => {
    await page.goto(`${PUBLIC}/`);
    await expect(page.locator('[data-feed-pos]')).toHaveText('1 / 5');
    // First item: there is no previous, so no previous link (with or without JavaScript's help).
    await expect(page.getByRole('link', { name: 'Previous item', exact: true })).toHaveCount(0);
    await page.getByRole('link', { name: 'Next item', exact: true }).click();
    await expect(page.locator('[data-feed-pos]')).toHaveText('2 / 5');
    const prev = page.getByRole('link', { name: 'Previous item', exact: true });
    await expect(prev).toBeVisible();
    await expect(prev).toHaveAttribute('rel', 'prev');
    await expect(prev).toHaveAttribute('href', /^\/item\//);
    await expect(page.locator('[data-feed-controls] a:not([href])')).toHaveCount(0);
    await prev.click();
    await expect(page.locator('[data-feed-pos]')).toHaveText('1 / 5');
    await expect(prev).toBeHidden();
    await expect(page.locator('[data-feed-controls] a:not([href])')).toHaveCount(0);
  });
});

/**
 * Which file the browser picks with each `sizes`, for a portrait (3:4) photo's
 * files, the commonest shape here. Synthetic: no page, no network.
 */
async function pick(browser: Browser, sizes: string, w: number, dpr: number): Promise<number> {
  const ctx = await browser.newContext({
    viewport: { width: w, height: 900 },
    deviceScaleFactor: dpr,
  });
  try {
    const page = await ctx.newPage();
    const srcset = [300, 600, 900, 1200, 1536]
      .map((x) => `https://example.invalid/w${x}.webp ${x}w`)
      .join(', ');
    // The site's own viewport tag (layouts/Base.astro). Without it, a phone
    // context (the mobile-webkit project's isMobile carries over to
    // browser.newContext) lays the page out 980 px wide, as phones do for
    // pages without one, and picks a larger file than the site gets.
    await page.setContent(
      `<meta name="viewport" content="width=device-width, initial-scale=1"><img alt="" srcset="${srcset}" sizes="${sizes}">`,
    );
    const src = await page.locator('img').evaluate((i: HTMLImageElement) => i.currentSrc);
    return Number(/w(\d+)\.webp$/.exec(src)?.[1]);
  } finally {
    await ctx.close();
  }
}

test.describe('right-sized files', () => {
  test('phones fetch about 1.6–2× files; wider screens are unchanged', async ({ browser }) => {
    // Lighthouse's phone (412 px, 1.75×) and an iPhone (393 px, 3×): the
    // item photo was the 900 px (Lighthouse) and 1200 px (iPhone) file.
    expect(await pick(browser, CAROUSEL_SIZES, 412, 1.75)).toBe(600);
    expect(await pick(browser, CAROUSEL_SIZES, 393, 3)).toBe(600);
    // Grid cards and tiles were the 600 px file on both.
    expect(await pick(browser, CARD_SIZES, 412, 1.75)).toBe(300);
    expect(await pick(browser, CARD_SIZES, 393, 3)).toBe(300);
    // A 2× laptop: as before (44rem × 2 → 1536; 16rem cards × 2 → 600).
    expect(await pick(browser, CAROUSEL_SIZES, 1440, 2)).toBe(1536);
    expect(await pick(browser, CARD_SIZES, 1440, 2)).toBe(600);
  });
});
