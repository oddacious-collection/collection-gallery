/**
 * Long descriptions in a feed (D-181): three lines, then Show more, which
 * opens the rest in place (Show less closes it). Short descriptions get no
 * button; without JavaScript the whole text shows; the item page's own item
 * is never cut.
 */
import AxeBuilder from '@axe-core/playwright';
import type { Locator, Page } from '@playwright/test';
import { expect, test } from './test.ts';
import { PUBLIC } from './helpers.ts';

const LONG = 'signed-poetry-chapbook';
const SHORT = 'seymchan-pallasite-slice';
// Oldest first: the long one leads the home feed.
const FEED = `${PUBLIC}/?sort=oldest`;

const article = (page: Page, slug: string) => page.locator(`article[data-slug="${slug}"]`);
/** Is the description cut short (the last line of text below its box)? */
const isCut = (prose: Locator) =>
  prose.evaluate((el) => {
    const r = document.createRange();
    r.selectNodeContents(el);
    return r.getBoundingClientRect().bottom > el.getBoundingClientRect().bottom + 1;
  });

test.describe('Show more on long descriptions in a feed (D-181)', () => {
  test('a long description is cut to three lines; Show more opens and closes it', async ({
    page,
  }) => {
    await page.goto(FEED);
    const item = article(page, LONG);
    const prose = item.locator('.prose');
    const button = item.getByRole('button', { name: 'Show more' });
    await expect(button).toBeVisible();
    await expect(button).toHaveAttribute('aria-expanded', 'false');
    await expect(button).toHaveAttribute('aria-controls', `d-${LONG}`);
    await expect(prose).toHaveAttribute('id', `d-${LONG}`);
    expect(await isCut(prose)).toBe(true);
    // Three lines tall, plus at most two gaps between paragraphs.
    const { height, line, gap } = await prose.evaluate((el) => ({
      height: el.getBoundingClientRect().height,
      line: parseFloat(getComputedStyle(el).lineHeight),
      gap: parseFloat(getComputedStyle(el.firstElementChild ?? el).marginBottom),
    }));
    expect(height).toBeGreaterThanOrEqual(line * 3 - 2);
    expect(height).toBeLessThanOrEqual(line * 3 + gap * 2 + 2);
    // Screen readers still get the whole text (clipping only).
    await expect(prose).toContainText('broadside of the first poem');

    await button.click();
    const less = item.getByRole('button', { name: 'Show less' });
    await expect(less).toHaveAttribute('aria-expanded', 'true');
    expect(await isCut(prose)).toBe(false);
    await expect(prose.getByRole('link', { name: 'the books' })).toBeVisible();
    await less.click();
    await expect(button).toHaveAttribute('aria-expanded', 'false');
    expect(await isCut(prose)).toBe(true);
    // Everything else under the item stays where it was.
    await expect(item.locator('.item-license')).toBeVisible();
    await expect(item.locator('.item-tags, .item-cats').first()).toBeVisible();
  });

  test('works from the keyboard, and the focus stays on the button', async ({ page }) => {
    await page.goto(FEED);
    const item = article(page, LONG);
    const button = item.locator('.more-toggle');
    await button.focus();
    await page.keyboard.press('Enter');
    await expect(button).toHaveText('Show less');
    await expect(button).toHaveAttribute('aria-expanded', 'true');
    await expect(button).toBeFocused();
    await page.keyboard.press('Space');
    await expect(button).toHaveText('Show more');
    await expect(button).toHaveAttribute('aria-expanded', 'false');
    await expect(button).toBeFocused();
    // Tabbing to the link hidden in the cut-off part opens the text.
    await item.locator('.prose a').focus();
    await expect(button).toHaveAttribute('aria-expanded', 'true');
    expect(await isCut(item.locator('.prose'))).toBe(false);
  });

  test('a short description has no button and is not cut', async ({ page }) => {
    // Three lines (a sentence and two list items) only where the sentence
    // fits on one line. At an iPhone's 393 px it just fits with Windows'
    // and Apple's fonts, but not with Linux's wider fallback font (CI's
    // mobile-webkit), where it is four lines and Show more is right. So:
    // checked at a width where it fits in any font, then at 320 px, where it
    // wraps in any font and the button appears (checked again on resize).
    await page.setViewportSize({ width: 768, height: 900 });
    await page.goto(FEED);
    const item = article(page, SHORT);
    await expect(item.locator('.prose')).toContainText('Magadan, Russia');
    await expect(item.locator('.more-toggle')).toBeHidden();
    await expect(item.locator('.prose')).not.toHaveClass(/is-clamped/);
    await page.setViewportSize({ width: 320, height: 640 });
    await expect(item.locator('.more-toggle')).toBeVisible();
    await expect(item.locator('.prose')).toHaveClass(/is-clamped/);
  });

  test('the item page shows its own item in full', async ({ page }) => {
    await page.goto(`${PUBLIC}/item/${LONG}`);
    const own = page.locator('article').first();
    await expect(own.locator('.more-toggle')).toHaveCount(0);
    expect(await isCut(own.locator('.prose'))).toBe(false);
  });

  test('at 320 px the button still works and nothing scrolls sideways', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await page.goto(FEED);
    const item = article(page, LONG);
    const button = item.locator('.more-toggle');
    await expect(button).toBeVisible();
    await button.click();
    await expect(button).toHaveText('Show less');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      320,
    );
  });

  for (const colorScheme of ['light', 'dark'] as const) {
    test(`axe passes with the button, closed and open (${colorScheme})`, async ({ page }) => {
      await page.emulateMedia({ colorScheme });
      await page.goto(FEED);
      const button = article(page, LONG).locator('.more-toggle');
      await expect(button).toBeVisible();
      const scan = async () =>
        (
          await new AxeBuilder({ page })
            .include(`article[data-slug="${LONG}"]`)
            .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
            .analyze()
        ).violations.map((v) => `${v.id}: ${v.nodes[0]?.html}`);
      expect(await scan()).toEqual([]);
      await button.click();
      expect(await scan()).toEqual([]);
    });
  }
});

test.describe('without JavaScript (D-181)', () => {
  test.use({ javaScriptEnabled: false });
  test('the whole description shows, with no button', async ({ page }) => {
    await page.goto(FEED);
    const item = article(page, LONG);
    const prose = item.locator('.prose');
    await expect(item.locator('.more-toggle')).toHaveCount(0);
    await expect(prose).not.toHaveClass(/is-clamped/);
    await expect(prose).toHaveCSS('overflow', 'visible');
    await expect(prose.getByRole('link', { name: 'the books' })).toBeVisible();
  });
});
