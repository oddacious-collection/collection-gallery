/**
 * The view and visit beacon (M6 step 3; ANL-01, ANL-04) in a real browser:
 * first-party only, nothing stored in the browser, a view only once an item
 * has been on screen for a second, and the same empty answer for hidden,
 * unknown and malformed items, so it says nothing about what exists. Since
 * Train 8 the browser batches: one beacon every few seconds, and at once
 * when the page is left.
 */
import { expect, test } from './test.ts';
import { PUBLIC, expectNoCookies, firstParty } from './helpers.ts';
import { HIDDEN_SLUGS, PUBLIC_SLUGS } from './seed-data.ts';

test.describe('view and visit beacon (ANL-01, ANL-04)', () => {
  test('an item page sends its visit and view in one batch, to this site only, storing nothing', async ({
    page,
  }) => {
    const beacons: URLSearchParams[] = [];
    const elsewhere: string[] = [];
    page.on('request', (r) => {
      const u = new URL(r.url());
      if (!firstParty(r.url())) elsewhere.push(r.url());
      else if (u.pathname === '/beacon') beacons.push(new URLSearchParams(r.postData() ?? ''));
    });
    const slug = PUBLIC_SLUGS[0] as string;
    await page.goto(`${PUBLIC}/item/${slug}`);
    // The batch goes out about 5 seconds after the visit was noted.
    await expect
      .poll(() => beacons.some((b) => b.getAll('s').includes(slug)), { timeout: 10_000 })
      .toBe(true);
    await page.waitForTimeout(1_500);
    expect(beacons.every((b) => b.get('k') === 'b')).toBe(true);
    // One visit (from nowhere: no referrer) and one view of this item, in all.
    expect(beacons.filter((b) => b.has('r')).map((b) => b.get('r'))).toEqual(['']);
    expect(beacons.flatMap((b) => b.getAll('s')).filter((s) => s === slug)).toHaveLength(1);
    // Fewer beacons than things counted: batched, not one each.
    expect(beacons.length).toBe(1);
    expect(elsewhere).toEqual([]);
    const storage = await page.evaluate(() => ({
      local: localStorage.length,
      session: sessionStorage.length,
      cookies: document.cookie,
    }));
    expect(storage).toEqual({ local: 0, session: 0, cookies: '' });
  });

  test('what is waiting goes out at once when the visitor leaves the page', async ({ page }) => {
    const beacons: URLSearchParams[] = [];
    page.on('request', (r) => {
      if (new URL(r.url()).pathname === '/beacon')
        beacons.push(new URLSearchParams(r.postData() ?? ''));
    });
    const slug = PUBLIC_SLUGS[0] as string;
    await page.goto(`${PUBLIC}/item/${slug}`);
    // On screen long enough to count, then off to another page before the
    // 5-second batch is due.
    await page.waitForTimeout(1_600);
    expect(beacons).toEqual([]);
    await page.goto(`${PUBLIC}/about`);
    await expect
      .poll(() => beacons.some((b) => b.getAll('s').includes(slug)), { timeout: 3_000 })
      .toBe(true);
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
    // A batch (Train 8) answers the same, whatever it holds.
    const batch = await request.post(`${PUBLIC}/beacon`, {
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        'sec-fetch-site': 'same-origin',
        origin: PUBLIC,
      },
      data: `k=b&r=&s=${PUBLIC_SLUGS[0]}&s=${HIDDEN_SLUGS[0]}&s=no-such-item`,
    });
    expect({
      status: batch.status(),
      body: await batch.text(),
      type: batch.headers()['content-type'],
    }).toEqual(reference);
  });

  test("the owner's don't-count-me cookie changes no answer (D-211)", async ({ request }) => {
    const cookie = 'cg_nocount_local=1';
    for (const path of ['/', `/item/${PUBLIC_SLUGS[0]}`, '/search?q=nothing-like-this-anywhere']) {
      const get = async (headers: Record<string, string>) => {
        const res = await request.get(`${PUBLIC}${path}`, { headers });
        expectNoCookies(res);
        return { status: res.status(), body: await res.text() };
      };
      expect(await get({ cookie })).toEqual(await get({}));
    }
    const res = await request.post(`${PUBLIC}/beacon`, {
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        'sec-fetch-site': 'same-origin',
        origin: PUBLIC,
        cookie,
      },
      data: `k=b&r=&s=${PUBLIC_SLUGS[0]}`,
    });
    expectNoCookies(res);
    expect(res.status()).toBe(204);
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
