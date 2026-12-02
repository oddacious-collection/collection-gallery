/**
 * The contact page (§5.7) against the built public Worker. Cloudflare's
 * Turnstile script is replaced by a stub (no network in tests): the stub only
 * fills in the token field, as the real widget does. The real server-side
 * check is covered by the core tests.
 */
import AxeBuilder from '@axe-core/playwright';
import { type Route } from '@playwright/test';
import { expect, test } from './test.ts';
import { PUBLIC } from './helpers.ts';

const STUB = `document.querySelectorAll('.cf-turnstile').forEach((el) => {
  const i = document.createElement('input');
  i.type = 'hidden';
  i.name = 'cf-turnstile-response';
  i.value = 'stub-token';
  el.appendChild(i);
});`;

test('only /contact may load Turnstile, and only it takes a POST', async ({ request }) => {
  const contact = await request.get(`${PUBLIC}/contact`);
  expect(contact.status()).toBe(200);
  const csp = contact.headers()['content-security-policy'] ?? '';
  expect(csp).toContain("script-src 'self' https://challenges.cloudflare.com");
  expect(csp).toContain('frame-src https://challenges.cloudflare.com');
  const home = await request.get(`${PUBLIC}/`);
  expect(home.headers()['content-security-policy']).not.toContain('challenges.cloudflare.com');
  expect((await request.post(`${PUBLIC}/`, { form: { a: 'b' } })).status()).toBe(405);
  expect((await request.post(`${PUBLIC}/items`, { form: { a: 'b' } })).status()).toBe(405);
});

test('the form: accessible, no cookies, the item named, the honeypot refused', async ({
  page,
  context,
}) => {
  await page.route('https://challenges.cloudflare.com/**', (route: Route) =>
    route.fulfill({ status: 200, contentType: 'text/javascript', body: STUB }),
  );
  await page.goto(`${PUBLIC}/contact?item=seymchan-pallasite-slice`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Ask to use a photo');
  await expect(page.getByRole('link', { name: 'Seymchan pallasite slice' })).toBeVisible();
  const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag22aa']).analyze();
  expect(axe.violations.map((v) => `${v.id}: ${v.nodes[0]?.html}`)).toEqual([]);

  // A bot that fills the hidden field is refused, and the visitor's text is kept.
  await page.getByLabel('Your name').fill('Jane');
  await page.getByLabel('Your email address (for the reply)').fill('jane@example.net');
  await page.getByLabel('Message').fill('May I use it?');
  await page.evaluate(() => {
    (document.querySelector('input[name="website"]') as HTMLInputElement).value = 'spam';
  });
  await page.waitForTimeout(3200); // past the minimum time
  await page.getByRole('button', { name: 'Send' }).click();
  // Refused: by the honeypot (or, when test browsers share one address, the burst limit).
  await expect(page.getByRole('alert')).toContainText(/not a robot|Too many messages/);
  await expect(page.getByLabel('Message')).toHaveValue('May I use it?');
  expect(await context.cookies()).toEqual([]);
});

test('an unknown or private item is simply not named', async ({ page }) => {
  await page.route('https://challenges.cloudflare.com/**', (route: Route) =>
    route.fulfill({ status: 200, contentType: 'text/javascript', body: STUB }),
  );
  await page.goto(`${PUBLIC}/contact?item=sentinel-sql-private`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Contact');
  expect(await page.content()).not.toContain('SENTINEL');
});
