/**
 * On a list's feed the first item's photo loads alone (D-NEW-H-1, Train 7
 * lane H): the photo carousels of items after the first are laid out only
 * near the screen until the visitor scrolls (`content-visibility: auto` while
 * the feed has `data-defer`), so photos further down don't take the first
 * photo's bandwidth on a phone. The text is always laid out (D-NEW-H-2). Once the visitor scrolls, photos load well ahead
 * again; without JavaScript each item's photos load as it nears the screen.
 * Needs the seeded data (public-site.spec.ts).
 */
import type { Page } from '@playwright/test';
import { expect, test } from './test.ts';
import { PUBLIC } from './helpers.ts';

/** Lighthouse's phone: 412 × 823 CSS px at 1.75×. */
const PHONE = {
  viewport: { width: 412, height: 823 },
  deviceScaleFactor: 1.75,
  isMobile: true,
  hasTouch: true,
};

interface Shown {
  slug: string;
  /** Every file of the item's first photo (any of them may be the one picked). */
  files: string[];
  top: number;
  /** Not laid out yet (content-visibility skips it): the browser sees nothing inside. */
  skipped: boolean;
}

/** Each feed item with a photo: its first photo's files and where it starts. */
const items = (page: Page): Promise<Shown[]> =>
  page.locator('[data-feed] > article[data-item]').evaluateAll((els) =>
    els.flatMap((a) => {
      const img = a.querySelector('img');
      if (!img) return [];
      const files = [img.src, ...img.srcset.split(',').map((s) => s.trim().split(/\s+/)[0] ?? '')];
      return [
        {
          slug: (a as HTMLElement).dataset['slug'] ?? '',
          files: files.filter((f) => f !== ''),
          top: a.getBoundingClientRect().top + window.scrollY,
          skipped: !img.checkVisibility({ contentVisibilityAuto: true }),
        },
      ];
    }),
  );

const loaded = (page: Page, slug: string) =>
  page
    .locator(`[data-feed] > article[data-slug="${slug}"] img`)
    .first()
    .evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0);

test.describe('the first feed photo loads alone (D-NEW-H-1)', () => {
  test.use(PHONE);
  test.skip(
    ({ browserName }) => browserName !== 'chromium',
    'Lighthouse and Android phones are Chromium; WebKit decides lazy loading its own way',
  );

  test('photos far down wait for the first scroll, then load before they are on screen', async ({
    page,
  }) => {
    const requested = new Set<string>();
    page.on('request', (r) => {
      if (r.url().includes('/media/')) requested.add(r.url());
    });
    await page.goto(`${PUBLIC}/`);
    const feed = page.locator('[data-feed]');
    await expect(feed).toHaveAttribute('data-defer', '');
    const shown = await items(page);
    const firstSlug = shown[0]?.slug ?? '';
    await expect.poll(() => loaded(page, firstSlug)).toBe(true);
    await page.waitForLoadState('networkidle');
    // Items the browser has not laid out (further down than about a screen
    // below this one): nothing of theirs yet. Without data-defer Chromium
    // fetches lazy photos 1,250–3,000 px ahead, so these would be loading.
    const far = shown.filter((s) => s.skipped);
    expect(far.length).toBeGreaterThan(0);
    for (const s of far) {
      expect(
        s.files.filter((f) => requested.has(f)),
        `${s.slug} waits`,
      ).toEqual([]);
    }
    // A small scroll lifts it: the far photos start loading while still below the screen.
    await page.mouse.wheel(0, 40);
    await expect(feed).not.toHaveAttribute('data-defer');
    const next = far[0];
    if (!next) throw new Error('no far item');
    await expect.poll(() => next.files.some((f) => requested.has(f))).toBe(true);
    const top = await page
      .locator(`[data-feed] > article[data-slug="${next.slug}"]`)
      .evaluate((a) => a.getBoundingClientRect().top);
    expect(top).toBeGreaterThan(PHONE.viewport.height);
  });

  test('a jump far down keeps the item there when the rest is laid out', async ({ page }) => {
    await page.goto(`${PUBLIC}/`);
    const feed = page.locator('[data-feed]');
    await expect(feed).toHaveAttribute('data-defer', '');
    const article = page.locator('[data-feed] > article[data-item]').nth(3);
    // Straight to the fourth item (as a dragged scrollbar or find-in-page would).
    await article.evaluate((a) =>
      window.scrollTo(0, a.getBoundingClientRect().top + window.scrollY),
    );
    await expect(feed).not.toHaveAttribute('data-defer');
    await expect
      .poll(() => article.evaluate((a) => Math.abs(a.getBoundingClientRect().top)))
      .toBeLessThan(2);
  });
});

test.describe('feed photos without JavaScript (D-NEW-H-1)', () => {
  test.use({ ...PHONE, javaScriptEnabled: false });

  test('every item’s photo loads as it comes on screen', async ({ page }) => {
    await page.goto(`${PUBLIC}/`);
    await expect(page.locator('[data-feed]')).toHaveAttribute('data-defer', '');
    const shown = await items(page);
    expect(shown.length).toBeGreaterThan(2);
    for (const s of shown) {
      const article = page.locator(`[data-feed] > article[data-slug="${s.slug}"]`);
      await article.scrollIntoViewIfNeeded();
      await expect.poll(() => loaded(page, s.slug), `${s.slug} loads`).toBe(true);
    }
  });
});

test.describe('waiting photos never move the text (D-NEW-H-2)', () => {
  test.use(PHONE);

  test('every item’s text is laid out, and no link or button sits on another item’s', async ({
    page,
  }) => {
    await page.goto(`${PUBLIC}/`);
    await expect(page.locator('[data-feed]')).toHaveAttribute('data-defer', '');
    // Lighthouse's target-size check failed on home when a waiting item's text
    // spilled out of its guessed height onto the next item's links.
    const report = await page.locator('[data-feed]').evaluate((feed) => {
      const textSkipped = [...feed.querySelectorAll<HTMLElement>('.item-text')]
        .filter((t) => !t.checkVisibility({ contentVisibilityAuto: true }))
        .map((t) => t.closest<HTMLElement>('article')?.dataset['slug']);
      const targets = [...feed.querySelectorAll<HTMLElement>('a[href], button')].filter(
        (el) => !el.closest('[hidden]') && el.getClientRects().length > 0,
      );
      const overlaps: string[] = [];
      for (const [i, a] of targets.entries()) {
        for (const b of targets.slice(i + 1)) {
          if (a.closest('article') === b.closest('article')) continue;
          for (const ra of a.getClientRects()) {
            for (const rb of b.getClientRects()) {
              const hit =
                ra.width > 0 &&
                rb.width > 0 &&
                ra.left < rb.right &&
                rb.left < ra.right &&
                ra.top < rb.bottom &&
                rb.top < ra.bottom;
              if (hit) overlaps.push(`${a.outerHTML.slice(0, 60)} × ${b.outerHTML.slice(0, 60)}`);
            }
          }
        }
      }
      return { textSkipped, overlaps: [...new Set(overlaps)] };
    });
    expect(report.textSkipped).toEqual([]);
    expect(report.overlaps).toEqual([]);
  });
});
