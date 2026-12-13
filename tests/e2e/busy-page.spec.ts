/**
 * The busy page (Train 8, interface I-2), as seen from outside.
 *
 * The pipeline keeps the busy page internal: it asks the app for `/busy`
 * itself when it must refuse (counter unconfirmed for 60 s, a render that
 * threw: 503; the per-visitor render limit: the same body as 429). An outside
 * request for `/busy`, or for `/500` (Astro also serves 500.astro there),
 * gets the ordinary 404, so nobody can fill the spike alert with it.
 *
 * What the pipeline does with the page (503/429, no-store, no Retry-After,
 * the log rule removed) is tested in core: edge-cache-counter.test.ts, "the
 * busy page (I-2)" and "rec. 5". Locally there is no outside path to the page
 * itself on purpose: the edge cache is off and the render limit is high, and
 * a test-only door would be a door in production too.
 */
import { expect, test } from './test.ts';
import { PUBLIC, expectNoCookies, expectSecurityHeaders } from './helpers.ts';

test.describe('busy page (I-2)', () => {
  for (const path of ['/busy', '/500']) {
    test(`${path} from outside is the ordinary 404`, async ({ request }) => {
      const res = await request.get(`${PUBLIC}${path}`);
      const unknown = await request.get(`${PUBLIC}/no-such-page-for-busy-test`);
      expect(res.status()).toBe(404);
      expect(await res.text()).toBe(await unknown.text());
      expect(res.headers()['retry-after']).toBeUndefined();
      expect(res.headers()['x-cg-rule']).toBeUndefined();
      expectSecurityHeaders(res, 'public');
      expectNoCookies(res);
    });
  }
});
