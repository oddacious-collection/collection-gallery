/**
 * TEMPORARY diagnostic (Train 7 lane H follow-up, never merged): which
 * elements axe's target-size flags on home on Lighthouse's phone, on Linux.
 * Lighthouse in CI fails it on home only; it passes on Windows.
 */
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from './test.ts';
import { PUBLIC } from './helpers.ts';

test.use({
  viewport: { width: 412, height: 823 },
  deviceScaleFactor: 1.75,
  isMobile: true,
  hasTouch: true,
});
test.skip(({ browserName }) => browserName !== 'chromium', 'diagnostic');

for (const origin of [PUBLIC, 'https://oddacioustreasures.com']) {
  for (const state of ['initial', 'tall-and-back', 'undeferred']) {
    test(`target-size ${origin} ${state}`, async ({ page }) => {
      await page.goto(`${origin}/`);
      await page.waitForLoadState('load');
      await page.waitForTimeout(1500);
      if (state === 'tall-and-back') {
        const h = await page.evaluate(() => document.documentElement.scrollHeight);
        await page.setViewportSize({ width: 412, height: Math.min(h, 16000) });
        await page.waitForTimeout(1500);
        await page.setViewportSize({ width: 412, height: 823 });
        await page.waitForTimeout(500);
      }
      if (state === 'undeferred') {
        await page.mouse.wheel(0, 20);
        await page.waitForTimeout(800);
      }
      const r = await new AxeBuilder({ page }).withRules(['target-size']).analyze();
      const bad = [...r.violations, ...r.incomplete].flatMap((v) =>
        v.nodes.map((n) => ({
          kind: v === r.violations[0] ? 'violation' : 'incomplete',
          target: n.target.join(' '),
          html: n.html.slice(0, 160),
          why: [...n.any, ...n.all, ...n.none]
            .map((c) => `${c.id}: ${c.message} ${JSON.stringify(c.data)}`)
            .join(' | ')
            .slice(0, 600),
          related: [...n.any, ...n.all, ...n.none].flatMap((c) =>
            (c.relatedNodes ?? []).map((x) => x.html.slice(0, 120)),
          ),
        })),
      );
      expect(bad, JSON.stringify(bad, null, 1)).toEqual([]);
    });
  }
}
