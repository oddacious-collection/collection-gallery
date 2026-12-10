/**
 * The photo-size ladder (Train 7 lane M, D-NEW-M-1): with 600 and 1000 px
 * files, phones fetch a smaller file for a landscape photo at the same
 * sharpness, and nothing gets softer. Synthetic, like photo-priority.spec.ts:
 * the real `sizes` strings, srcsets built from the real upload plan (and the
 * ladder before Train 7), no page and no network.
 */
import type { Browser } from '@playwright/test';
import { CAROUSEL_SIZES } from '../../apps/public/src/lib/photo-sizes.ts';
import { scaledTo, uploadPlan } from '../../packages/core/src/media/index.ts';
import { expect, test } from './test.ts';

const OLD_EDGES = [400, 800, 1200, 1600, 2048];

/** The public widths of a master's files, narrowest first: today's ladder, or the old one. */
function widths(w: number, h: number, ladder: 'new' | 'old'): number[] {
  if (ladder === 'new')
    return uploadPlan(w, h).flatMap((p) => (p.role === 'image' ? [p.width] : []));
  return [...new Set(OLD_EDGES.map((e) => scaledTo(w, h, e).width))];
}

async function pick(browser: Browser, files: number[], vw: number, dpr: number): Promise<number> {
  const ctx = await browser.newContext({
    viewport: { width: vw, height: 900 },
    deviceScaleFactor: dpr,
  });
  try {
    const page = await ctx.newPage();
    const srcset = files.map((x) => `https://example.invalid/w${x}.webp ${x}w`).join(', ');
    // The site's own viewport tag (layouts/Base.astro). Without it, a phone
    // context (the mobile-webkit project's isMobile carries over to
    // browser.newContext) lays the page out 980 px wide, as phones do for
    // pages without one, and picks a larger file than the site gets.
    await page.setContent(
      `<meta name="viewport" content="width=device-width, initial-scale=1"><img alt="" srcset="${srcset}" sizes="${CAROUSEL_SIZES}">`,
    );
    const src = await page.locator('img').evaluate((i: HTMLImageElement) => i.currentSrc);
    return Number(/w(\d+)\.webp$/.exec(src)?.[1]);
  } finally {
    await ctx.close();
  }
}

const LANDSCAPE = [4608, 3072] as const; // 3:2
const PORTRAIT = [3024, 4032] as const; // 3:4

test('the new sizes are listed in order, once each', () => {
  expect(widths(...LANDSCAPE, 'new')).toEqual([400, 600, 800, 1000, 1200, 1600, 2048]);
  expect(widths(...PORTRAIT, 'new')).toEqual([300, 450, 600, 750, 900, 1200, 1536]);
});

test.describe('which file a carousel photo fetches', () => {
  test('phones: a landscape photo takes the 600 px file, not the 800 px one', async ({
    browser,
  }) => {
    // Lighthouse's phone (412 px, 1.75×) and an iPhone (393 px, 3×).
    for (const [vw, dpr] of [
      [412, 1.75],
      [393, 3],
    ] as const) {
      expect(await pick(browser, widths(...LANDSCAPE, 'old'), vw, dpr)).toBe(800);
      expect(await pick(browser, widths(...LANDSCAPE, 'new'), vw, dpr)).toBe(600);
      // Portrait: 600 px wide either way (450 would be softer than PHONE_DENSITY).
      expect(await pick(browser, widths(...PORTRAIT, 'new'), vw, dpr)).toBe(600);
    }
  });

  test('a 1× desktop: a portrait photo takes the 750 px file, not 900; nothing gets smaller than drawn', async ({
    browser,
  }) => {
    expect(await pick(browser, widths(...PORTRAIT, 'old'), 1440, 1)).toBe(900);
    expect(await pick(browser, widths(...PORTRAIT, 'new'), 1440, 1)).toBe(750);
    expect(await pick(browser, widths(...LANDSCAPE, 'new'), 1440, 1)).toBe(800);
    // A 2× laptop: the same file as with the old ladder (which one is the
    // browser's choice: Chromium takes 2048, WebKit 1600 for a landscape photo).
    for (const [w, h] of [LANDSCAPE, PORTRAIT]) {
      expect(await pick(browser, widths(w, h, 'new'), 1440, 2)).toBe(
        await pick(browser, widths(w, h, 'old'), 1440, 2),
      );
    }
  });
});
