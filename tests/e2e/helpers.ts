import { expect, type APIResponse, type Page } from '@playwright/test';
import {
  securityHeaders,
  type HeaderOptions,
  type HostKind,
} from '../../packages/core/src/headers.ts';

export const PUBLIC = 'http://localhost:4321';
export const ADMIN = 'http://localhost:4322';
/**
 * The local media host (M7 step 4): scripts/media-host.ts forwards it to the
 * public Worker, which serves photo and video files only there (MEDIA_ORIGIN).
 */
export const MEDIA = 'http://localhost:4323';

/**
 * A request our own site makes: anything on the public host, and files on
 * the media host (nothing else exists there). Everything else is third-party.
 */
export function firstParty(url: string): boolean {
  return url.startsWith(`${PUBLIC}/`) || url.startsWith(`${MEDIA}/media/`);
}

type HeaderSource = Pick<APIResponse, 'headers'>;

/**
 * TST-04: every response carries the full security header set for its host.
 * The public Worker's own answers name the media host in their CSP; static
 * files (`_headers`) and the media host pass their own `extra`.
 */
export function expectSecurityHeaders(
  res: HeaderSource,
  host: HostKind,
  extra: Partial<HeaderOptions> = host === 'public' ? { mediaOrigin: MEDIA } : {},
): void {
  const actual = res.headers();
  for (const [name, value] of Object.entries(
    securityHeaders({ ...extra, host, environment: 'local' }),
  )) {
    expect(actual[name.toLowerCase()], `${name} on ${host}`).toBe(value);
  }
}

/** INV-3 / SEC-08: the public host never sets cookies. */
export function expectNoCookies(res: HeaderSource): void {
  expect(res.headers()['set-cookie']).toBeUndefined();
}

/**
 * On phones (under 40rem, D-205) a list's view switch, Newest | Oldest and
 * the category toggle sit inside its "Feed · Filter" button: open it there.
 * On wider screens they are in view already, and this does nothing.
 */
export async function openListToolsOnPhones(page: Page): Promise<void> {
  const phone = await page.evaluate(() => matchMedia('(max-width: 39.99rem)').matches);
  if (!phone) return;
  const panel = page.locator('.list-head > .filter-panel');
  if (await panel.evaluate((d) => (d as HTMLDetailsElement).open)) return;
  await panel.locator('> summary').click();
  await expect(panel).toHaveAttribute('open', '');
}
