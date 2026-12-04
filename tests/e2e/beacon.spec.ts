/**
 * The view and visit beacon (M6 step 3; ANL-01, ANL-04) in a real browser:
 * first-party only, nothing stored in the browser, a view only once an item
 * has been on screen for a second, and the same empty answer for hidden,
 * unknown and malformed items, so it says nothing about what exists.
 */
import { expect, test } from './test.ts';
import { PUBLIC, expectNoCookies, firstParty } from './helpers.ts';
import { HIDDEN_SLUGS, PUBLIC_SLUGS } from './seed-data.ts';

test.describe('view and visit beacon (ANL-01, ANL-04)', () => {
  test('an item page sends one visit and one view, to this site only, storing nothing', async ({
    page,
  }) => {
    const beacons: string[] = [];
    const elsewhere: string[] = [];
    page.on('request', (r) => {
      const u = new URL(r.url());
      if (!firstParty(r.url())) elsewhere.push(r.url());
      else if (u.pathname === '/beacon') beacons.push(r.postData() ?? '');
    });
    const slug = PUBLIC_SLUGS[0] as string;
    await page.goto(`${PUBLIC}/item/${slug}`);
    await expect
      .poll(() => beacons.some((b) => b.startsWith('k=view')), { timeout: 5_000 })
      .toBe(true);
    await page.waitForTimeout(1_500);
    expect(beacons.filter((b) => b.startsWith('k=visit'))).toEqual(['k=visit&r=']);
    expect(beacons.filter((b) => b === `k=view&s=${slug}`)).toHaveLength(1);
    expect(elsewhere).toEqual([]);
    const storage = await page.evaluate(() => ({
      local: localStorage.length,
      session: sessionStorage.length,
      cookies: document.cookie,
    }));
    expect(storage).toEqual({ local: 0, session: 0, cookies: '' });
  });

  test('answers the same for public, hidden, unknown and malformed items', async ({ request }) => {
    const send = async (s: string) => {
      const res = await request.post(`${PUBLIC}/beacon`, {
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          'sec-fetch-site': 'same-origin',
          origin: PUBLIC,
        },
        data: new URLSearchParams({ k: 'view', s }).toString(),
      });
      expectNoCookies(res);
      return { status: res.status(), body: await res.text(), type: res.headers()['content-type'] };
    };
    const reference = await send(PUBLIC_SLUGS[0] as string);
    expect(reference.status).toBe(204);
    for (const s of [HIDDEN_SLUGS[0] as string, 'no-such-item-anywhere', '../etc/passwd', ''])
      expect(await send(s)).toEqual(reference);
  });

  test('a beacon from another site is refused before it is read, and GET is not allowed', async ({
    request,
  }) => {
    const res = await request.post(`${PUBLIC}/beacon`, {
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        'sec-fetch-site': 'cross-site',
        origin: PUBLIC,
      },
      data: 'k=view&s=x',
    });
    // Astro's origin check (security.checkOrigin) refuses it first, the same
    // for every item, so it says nothing about what exists.
    expect(res.status()).toBe(403);
    expect((await request.get(`${PUBLIC}/beacon`)).status()).not.toBe(200);
  });
});
