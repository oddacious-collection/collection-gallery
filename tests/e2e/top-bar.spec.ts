/**
 * The bar on every page (D-213): Latest, Collections and Surprise me, in the
 * same place everywhere, and still in view after scrolling. On phones only
 * the row of links stays, so photos keep the screen. Needs the seeded data
 * (public-site.spec.ts).
 */
import AxeBuilder from '@axe-core/playwright';
import type { Locator, Page } from '@playwright/test';
import { expect, test } from './test.ts';
import { PUBLIC } from './helpers.ts';

const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

const PAGES = [
  { path: '/', current: 'Latest' },
  { path: '/?view=grid', current: 'Latest' },
  { path: '/collections', current: 'Collections' },
  { path: '/category/meteorites', current: 'Collections' },
  { path: '/item/seymchan-pallasite-slice', current: null },
  { path: '/item/seymchan-pallasite-slice?in=meteorites', current: null },
  { path: '/item/seymchan-pallasite-slice/similar', current: null },
  { path: '/search?q=iron', current: null },
  { path: '/about', current: null },
  { path: '/no-such-page', current: null },
];

const nav = (page: Page) => page.getByRole('navigation', { name: 'Site', exact: true });

/** Scroll without a mouse wheel (mobile WebKit has none). */
async function scrollDown(page: Page, to: number): Promise<void> {
  await expect
    .poll(async () => {
      await page.evaluate((y) => window.scrollTo(0, y), to);
      return page.evaluate(() => window.scrollY);
    })
    .toBeGreaterThan(300);
}

/** Where an element is drawn in the window. */
async function box(l: Locator) {
  const b = await l.boundingBox();
  if (!b) throw new Error('not drawn');
  return b;
}

test('the bar fits every width, also in a wide font and with a long name', async ({ page }) => {
  await page.goto(`${PUBLIC}/`);
  // The font is the device's own, and some are a fifth wider than others:
  // Verdana and DejaVu Sans are about the widest (Windows/Mac and Linux).
  await page.evaluate(() => {
    document.documentElement.style.setProperty('--font-sans', "Verdana, 'DejaVu Sans', sans-serif");
    const name = document.querySelector('.site-name');
    if (name) name.textContent = 'Oddities and Curiosities';
  });
  for (const width of [320, 344, 360, 375, 393, 430, 639, 640, 768, 959, 960, 1024, 1280]) {
    await page.setViewportSize({ width, height: 700 });
    const bar = await page.evaluate(() => {
      const right = (s: string) =>
        [...document.querySelectorAll(s)].map((e) => e.getBoundingClientRect().right);
      return {
        scroll: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        right: Math.max(...right('.site-header *')),
        links: [...document.querySelectorAll('.site-nav a')].map((e) => {
          const r = e.getBoundingClientRect();
          return { left: r.left, right: r.right, height: r.height };
        }),
      };
    });
    expect(bar.scroll, `${width}`).toBe(0);
    expect(bar.right, `${width}`).toBeLessThanOrEqual(width);
    for (const [i, l] of bar.links.entries()) {
      expect(l.height, `${width}`).toBeGreaterThanOrEqual(44);
      if (i) expect(l.left, `${width}`).toBeGreaterThanOrEqual(bar.links[i - 1]?.right ?? Infinity);
    }
  }
});

test('the same three links in the same place on every page; the current one is marked', async ({
  page,
}) => {
  let place: unknown;
  for (const { path, current } of PAGES) {
    await page.goto(`${PUBLIC}${path}`);
    const links = nav(page).getByRole('link');
    await expect(links, path).toHaveText(['Latest', 'Collections', 'Surprise me']);
    await expect(links.nth(0), path).toHaveAttribute('href', '/');
    await expect(links.nth(1), path).toHaveAttribute('href', '/collections');
    await expect(links.nth(2), path).toHaveAttribute('href', '/shuffle');
    await expect(nav(page).locator('[aria-current]'), path).toHaveText(current ? [current] : []);
    // Only in the bar, nowhere else on the page.
    await expect(page.locator('a[data-surprise]'), path).toHaveCount(1);
    const b = await box(nav(page));
    const now = { x: Math.round(b.x), y: Math.round(b.y), height: Math.round(b.height) };
    place ??= now;
    expect(now, path).toEqual(place);
  }
});

test('an item opened from a list still leads back to it; from everywhere, Latest is enough', async ({
  page,
}) => {
  await page.goto(`${PUBLIC}/item/seymchan-pallasite-slice?in=meteorites`);
  await expect(page.locator('.back-link a')).toHaveText('← Meteorites');
  await page.goto(`${PUBLIC}/item/seymchan-pallasite-slice`);
  await expect(page.locator('.back-link')).toHaveCount(0);
});

for (const size of [
  { width: 1280, height: 800, keeps: 'the whole bar', phone: false },
  { width: 768, height: 1024, keeps: 'the links', phone: true },
  { width: 375, height: 812, keeps: 'the links', phone: true },
  { width: 320, height: 640, keeps: 'the links', phone: true }, // 1280 px at 400 % zoom
]) {
  test.describe(`${size.width} × ${size.height}`, () => {
    test.use({ viewport: { width: size.width, height: size.height } });

    test(`after scrolling, ${size.keeps} stay at the top and work`, async ({ page }) => {
      await page.goto(`${PUBLIC}/`);
      const links = nav(page).getByRole('link');
      for (const l of await links.all()) {
        const b = await box(l);
        expect(b.height).toBeGreaterThanOrEqual(44);
        expect(b.width).toBeGreaterThanOrEqual(44);
        expect(b.x + b.width).toBeLessThanOrEqual(size.width);
      }
      // One row, none under another.
      const tops = await links.evaluateAll((els) => els.map((e) => e.getBoundingClientRect().top));
      expect(new Set(tops).size).toBe(1);

      await scrollDown(page, 1500);
      const bar = await box(page.locator('.site-header'));
      const row = await box(nav(page));
      expect(row.y).toBeGreaterThanOrEqual(0);
      // What stays is slim: about 68 px on computers, one row on phones.
      expect(bar.y + bar.height).toBeLessThanOrEqual(size.phone ? 60 : 72);
      const search = await box(page.getByRole('searchbox'));
      if (size.phone) expect(search.y + search.height).toBeLessThanOrEqual(1);
      else expect(search.y).toBeGreaterThanOrEqual(0);
      await nav(page).getByRole('link', { name: 'Collections' }).click();
      await expect(page).toHaveURL(`${PUBLIC}/collections`);
    });

    test('the next item stops below the bar, not under it', async ({ page }) => {
      await page.goto(`${PUBLIC}/item/seymchan-pallasite-slice`);
      await expect(page.locator('[data-feed] > article').nth(1)).toBeAttached();
      await page.keyboard.press('j');
      const next = page.locator('[data-feed] > article').nth(1);
      const bar = page.locator('.site-header');
      // How far below the bar it is once the smooth scroll has ended.
      const gap = async () => {
        const b = await box(bar);
        return (await box(next)).y - (b.y + b.height);
      };
      await expect.poll(gap).toBeLessThan(40);
      let last = NaN;
      await expect
        .poll(async () => {
          const now = await gap();
          const still = now === last;
          last = now;
          return still;
        })
        .toBe(true);
      expect(last).toBeGreaterThanOrEqual(0);
    });

    test('tabbing back to the search box after scrolling shows it (WCAG 2.4.11)', async ({
      page,
    }) => {
      await page.goto(`${PUBLIC}/`);
      await scrollDown(page, 1500);
      const search = page.getByRole('searchbox');
      await search.evaluate((e: HTMLElement) => e.focus({ preventScroll: true }));
      expect((await box(search)).y).toBeGreaterThanOrEqual(0);
    });

    test('scrolled, it passes axe', async ({ page }) => {
      await page.goto(`${PUBLIC}/item/seymchan-pallasite-slice`);
      await scrollDown(page, 600);
      await page.waitForLoadState('networkidle');
      const axe = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
      expect(axe.violations.map((v) => `${v.id}: ${v.nodes[0]?.html}`)).toEqual([]);
    });

    test('limited: the notice shows under the button, on the screen', async ({ page, request }) => {
      await page.goto(`${PUBLIC}/`);
      for (let i = 0; i < 12; i++)
        await request.get(`${PUBLIC}/shuffle/testtest?n=1`, { maxRedirects: 0 });
      const surprise = nav(page).getByRole('link', { name: 'Surprise me' });
      await surprise.click();
      const notice = page.locator('.surprise-notice');
      await expect(notice).toHaveText('Too many surprises right now. Please try again later.');
      const n = await box(notice);
      const s = await box(surprise);
      expect(n.y).toBeGreaterThanOrEqual(s.y + s.height - 1);
      expect(n.x).toBeGreaterThanOrEqual(0);
      expect(n.x + n.width).toBeLessThanOrEqual(size.width);
      await expect(page).toHaveURL(`${PUBLIC}/`);
    });
  });
}
