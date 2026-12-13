/**
 * The like button (ANL-03; M6 step 4) in a real browser: liking shows at
 * once and is remembered by the server for the day (nothing in the
 * browser), hidden items answer exactly like unliked public ones, and a
 * limited visitor is told only "try again later" (D-103, D-105). Since
 * Train 8 the server is asked only when the visitor reaches for the button
 * (hover, keyboard focus, press), never on page load.
 */
import { expect, test } from './test.ts';
import { PUBLIC, expectNoCookies } from './helpers.ts';
import { HIDDEN_SLUGS, PUBLIC_SLUGS } from './seed-data.ts';

// Headless Chromium names itself "HeadlessChrome", which the site rightly
// doesn't count; these tests are about the button, so every browser here
// introduces itself as an ordinary one.
test.use({
  userAgent:
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15',
});

const same = { 'sec-fetch-site': 'same-origin', origin: PUBLIC };
const form = { 'content-type': 'application/x-www-form-urlencoded' };

test.describe('likes (ANL-03)', () => {
  test('liking shows at once and is remembered by the server, not the browser', async ({
    page,
  }) => {
    // A new visitor each run: the server rightly remembers today's like, so a
    // fixed test address would already have liked it on a second run.
    const r = () => Math.floor(Math.random() * 256);
    await page.setExtraHTTPHeaders({ 'cf-connecting-ip': `198.19.${r()}.${r()}` });
    const asked: string[] = [];
    page.on('request', (r) => {
      if (new URL(r.url()).pathname === '/like') asked.push(r.method());
    });
    const slug = PUBLIC_SLUGS[1] as string;
    await page.goto(`${PUBLIC}/item/${slug}`);
    const button = page.locator(`article[data-slug="${slug}"] button[data-like]`);
    await expect(button).toBeVisible();
    await expect(button).toHaveAttribute('aria-pressed', 'false');
    // Nothing asked on load, however many buttons the page has.
    await page.waitForTimeout(1_000);
    expect(asked).toEqual([]);
    await button.click();
    await expect(button).toHaveAttribute('aria-pressed', 'true');
    // The like's answer is the new state: no check needed after it.
    expect(asked.filter((m) => m === 'POST')).toEqual(['POST']);
    // Counts stay admin-only by default (§16).
    await expect(button.locator('[data-like-count]')).toBeHidden();
    asked.length = 0;
    await page.reload();
    await expect(button).toBeVisible();
    // Liked today, but the page doesn't know until the visitor reaches for it.
    await page.waitForTimeout(1_000);
    expect(asked).toEqual([]);
    await expect(button).toHaveAttribute('aria-pressed', 'false');
    await button.hover();
    await expect(button).toHaveAttribute('aria-pressed', 'true');
    expect(asked).toEqual(['GET']);
    // Asked once only.
    await page.mouse.move(0, 0);
    await button.hover();
    await page.waitForTimeout(300);
    expect(asked).toEqual(['GET']);
    const stored = await page.evaluate(() => ({
      local: localStorage.length,
      session: sessionStorage.length,
      cookies: document.cookie,
    }));
    expect(stored).toEqual({ local: 0, session: 0, cookies: '' });
  });

  test('hidden, unknown and public-but-unliked items answer exactly the same', async ({
    request,
  }) => {
    const check = async (s: string) => {
      const res = await request.get(`${PUBLIC}/like?s=${encodeURIComponent(s)}`);
      expectNoCookies(res);
      return { status: res.status(), body: await res.text() };
    };
    const like = async (s: string) => {
      const res = await request.post(`${PUBLIC}/like`, {
        headers: { ...same, ...form },
        data: new URLSearchParams({ s }).toString(),
      });
      return { status: res.status(), body: await res.text() };
    };
    const reference = await check(PUBLIC_SLUGS[2] as string);
    expect(reference).toEqual({ status: 200, body: '{"liked":false}' });
    for (const s of [HIDDEN_SLUGS[0] as string, 'no-such-item', '../x']) {
      // A like answers "liked" whatever the item, so it says nothing either.
      expect(await like(s)).toEqual({ status: 200, body: '{"liked":true}' });
      expect(await check(s)).toEqual(reference);
    }
  });

  test('too many likes: "try again later", with no numbers or times', async ({ request }) => {
    const slug = PUBLIC_SLUGS[0] as string;
    let refused: { status: number; body: string; headers: Record<string, string> } | null = null;
    for (let i = 0; i < 15 && !refused; i++) {
      const res = await request.post(`${PUBLIC}/like`, {
        headers: { ...same, ...form },
        data: `s=${slug}`,
      });
      if (res.status() === 429)
        refused = { status: 429, body: await res.text(), headers: res.headers() };
    }
    expect(refused?.body).toBe('Please try again later.');
    expect(refused?.headers['retry-after']).toBeUndefined();
    expect(refused?.body).not.toMatch(/\d/);
  });
});
