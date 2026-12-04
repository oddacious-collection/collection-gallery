/**
 * Embeds (PUB-13) and hotlink protection (MED-11), the M5 exit criterion
 * "embed works on an external test page": a page on another origin frames
 * our item and category embeds (their photos load), while an <img> on that
 * same page pointing straight at our photo file is refused.
 */
import { createServer, type Server } from 'node:http';
import { expect, test } from './test.ts';
import { MEDIA, PUBLIC } from './helpers.ts';

// The other website: a real little server on another port, so the browser
// sees a genuinely different origin (a faked page has no address, and
// Chromium's Local Network Access check would block it from framing localhost).
let OTHER = '';
let otherPage = '';
let server: Server;
test.beforeAll(async () => {
  server = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(otherPage);
  });
  // Port 0: each test worker gets its own free port.
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const addr = server.address();
  OTHER = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
});
test.afterAll(async () => {
  await new Promise<void>((done) => server.close(() => done()));
});
const ITEM = 'seymchan-pallasite-slice';

test('embed headers: framable, and nothing else is', async ({ request }) => {
  const embed = await request.get(`${PUBLIC}/embed/item/${ITEM}`);
  expect(embed.status()).toBe(200);
  expect(embed.headers()['x-frame-options']).toBeUndefined();
  expect(embed.headers()['content-security-policy']).toContain('frame-ancestors *');
  expect(embed.headers()['set-cookie']).toBeUndefined();
  const body = await embed.text();
  expect(body).toContain('noindex');
  expect(body).not.toMatch(/<script/i);

  const page = await request.get(`${PUBLIC}/item/${ITEM}`);
  expect(page.headers()['x-frame-options']).toBe('DENY');
  expect(page.headers()['content-security-policy']).toContain("frame-ancestors 'none'");

  expect((await request.get(`${PUBLIC}/embed/item/no-such-item`)).status()).toBe(404);
  expect((await request.get(`${PUBLIC}/embed/category/no-such-category`)).status()).toBe(404);
});

test('another website can frame the embeds, but not show our files directly', async ({
  page,
  request,
}) => {
  // A photo file of the item, as its own page links it.
  const html = await (await request.get(`${PUBLIC}/embed/item/${ITEM}`)).text();
  // Photos come from the media host (M7 step 4).
  const mediaPath = new RegExp(`src="${MEDIA}(/media/[a-z0-9]+)"`).exec(html)?.[1];
  expect(mediaPath).toBeTruthy();

  otherPage = `<!doctype html><html lang="en"><head><title>Another site</title></head><body>
        <iframe id="item" src="${PUBLIC}/embed/item/${ITEM}" title="item" width="420" height="520"></iframe>
        <iframe id="cat" src="${PUBLIC}/embed/category/meteorites" title="category" width="420" height="420"></iframe>
        <img id="hotlink" src="${MEDIA}${mediaPath}" alt="hotlinked">
      </body></html>`;
  await page.goto(`${OTHER}/`);

  const item = page.frameLocator('#item');
  await expect(item.locator('.embed-title')).toHaveText('Seymchan pallasite slice');
  await expect
    .poll(() =>
      item
        .locator('img')
        .first()
        .evaluate((i) => (i as HTMLImageElement).naturalWidth),
    )
    .toBeGreaterThan(0);
  // The default licence (D-99) has no licence page to link: the credit names it.
  await expect(item.locator('.embed-credit')).toContainText('All rights reserved');

  const cat = page.frameLocator('#cat');
  await expect(cat.getByRole('heading', { name: 'Meteorites' })).toBeVisible();
  await expect
    .poll(() =>
      cat
        .locator('img')
        .first()
        .evaluate((i) => (i as HTMLImageElement).naturalWidth),
    )
    .toBeGreaterThan(0);

  // The direct <img> from the other site is refused (MED-11).
  await expect
    .poll(() =>
      page.locator('#hotlink').evaluate((i) => {
        const img = i as HTMLImageElement;
        return img.complete ? img.naturalWidth : -1;
      }),
    )
    .toBe(0);
});
