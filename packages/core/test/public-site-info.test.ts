/**
 * The public site's settings read (apps/public/src/lib/site.ts uses
 * per-request.ts, NFR-01): a page, its layout and its components share one
 * read per request, keyed on that request's `Astro.locals`, and never two
 * requests: a settings change shows on the very next request (well within
 * the 60 seconds of D-45). Tested here with the real settings table.
 */
import { env } from 'cloudflare:workers';
import { afterEach, describe, expect, it } from 'vitest';
import { oncePerRequest } from '../../../apps/public/src/lib/per-request.ts';
import { getPublicSettings } from '../src/public/index.ts';

async function setName(name: string | null) {
  if (name === null) {
    await env.DB.prepare("DELETE FROM settings WHERE key = 'site_name'").run();
    return;
  }
  await env.DB.prepare(
    "INSERT INTO settings (key, value, updated_at) VALUES ('site_name', ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
  )
    .bind(name, new Date().toISOString())
    .run();
}

/** As site.ts does: one settings read per request. */
function siteName() {
  let reads = 0;
  const name = oncePerRequest(async () => {
    reads++;
    return (await getPublicSettings(env.DB)).site_name;
  });
  return { name, reads: () => reads };
}

describe('one settings read per request, never shared between requests', () => {
  afterEach(() => setName(null));

  it('reuses the read within a request', async () => {
    const { name, reads } = siteName();
    await setName('First name');
    const locals = {};
    const a = name(locals);
    expect(name(locals)).toBe(a);
    expect(await a).toBe('First name');
    // Even after the setting changes, the same request keeps its one answer.
    await setName('Second name');
    expect(await name(locals)).toBe('First name');
    expect(reads()).toBe(1);
  });

  it('a new request reads the settings afresh', async () => {
    const { name, reads } = siteName();
    await setName('Before');
    const first = {};
    expect(await name(first)).toBe('Before');
    await setName('After');
    const second = {};
    expect(name(second)).not.toBe(name(first));
    expect(await name(second)).toBe('After');
    expect(await name(first)).toBe('Before');
    expect(reads()).toBe(2);
    // No locals: always a fresh read.
    expect(await name()).toBe('After');
    expect(await name()).toBe('After');
    expect(reads()).toBe(4);
  });
});
