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
  await page.goto(`${PUBLIC}/contact?item=seymchan-pallasite-slice&photo=1`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Contact');
  // Opened from a photo: the photo choice, the item named, that photo ticked.
  await expect(page.getByRole('radio', { name: 'Using one of my photos' })).toBeChecked();
  await expect(page.getByRole('link', { name: 'Seymchan pallasite slice' })).toBeVisible();
  await expect(page.getByRole('checkbox', { name: /Photo 1/ })).toBeChecked();
  const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag22aa']).analyze();
  expect(axe.violations.map((v) => `${v.id}: ${v.nodes[0]?.html}`)).toEqual([]);

  // A bot that fills the hidden field is refused, and the visitor's text is kept.
  await page.getByLabel('Your name').fill('Jane');
  await page.getByLabel('Your email address (for the reply)').fill('jane@example.net');
  await page.getByLabel('Message', { exact: true }).fill('May I use it?');
  await page.evaluate(() => {
    (document.querySelector('input[name="website"]') as HTMLInputElement).value = 'spam';
  });
  await page.waitForTimeout(3200); // past the minimum time
  await page.getByRole('button', { name: 'Send' }).click();
  // Refused: by the honeypot (or, when test browsers share one address, the burst limit).
  await expect(page.getByRole('alert')).toContainText(/not a robot|Too many messages/);
  await expect(page.getByLabel('Message', { exact: true })).toHaveValue('May I use it?');
  expect(await context.cookies()).toEqual([]);
});

test('an unknown or private item is simply not named', async ({ page }) => {
  await page.route('https://challenges.cloudflare.com/**', (route: Route) =>
    route.fulfill({ status: 200, contentType: 'text/javascript', body: STUB }),
  );
  await page.goto(`${PUBLIC}/contact?item=sentinel-sql-private&photo=1`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Contact');
  await expect(page.getByRole('checkbox')).toHaveCount(0);
  await expect(page.getByLabel('Link to the photo')).toBeVisible();
  const html = await page.content();
  expect(html).not.toContain('SENTINEL');
  expect(html).not.toContain('sentinel-sql-private');
});

test('the fork: a message hides the photo part; photos show it (D-102)', async ({ page }) => {
  await page.route('https://challenges.cloudflare.com/**', (route: Route) =>
    route.fulfill({ status: 200, contentType: 'text/javascript', body: STUB }),
  );
  await page.goto(`${PUBLIC}/contact`);
  await expect(page.getByRole('radio', { name: 'A message' })).toBeChecked();
  await expect(page.getByLabel("What you'd use it for")).toBeHidden();
  await expect(page.getByLabel('Link to the photo')).toBeHidden();
  await page.getByRole('radio', { name: 'Using one of my photos' }).check();
  await expect(page.getByLabel("What you'd use it for")).toBeVisible();
  await expect(page.getByLabel('Link to the photo')).toBeVisible();
  await expect(
    page.locator('form.contact-form').getByRole('link', { name: 'Using my photos' }),
  ).toBeVisible();
  const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag22aa']).analyze();
  expect(axe.violations.map((v) => `${v.id}: ${v.nodes[0]?.html}`)).toEqual([]);
});

test('each photo links to the form with that photo named (D-102)', async ({ page }) => {
  await page.goto(`${PUBLIC}/item/seymchan-pallasite-slice`);
  // The page is a feed: neighbouring items may load below; look in this item only.
  const ask = page
    .locator('article[data-slug="seymchan-pallasite-slice"]')
    .getByRole('link', { name: /^Ask to use this (photo|video)$/ });
  await expect(ask).toHaveAttribute('href', /\/contact\?item=seymchan-pallasite-slice&photo=1$/);
  await page.goto(`${PUBLIC}/item/seymchan-pallasite-slice/photo/1`);
  await expect(page.getByRole('link', { name: /^Ask to use this (photo|video)$/ })).toHaveAttribute(
    'href',
    /\/contact\?item=seymchan-pallasite-slice&photo=1$/,
  );
});
