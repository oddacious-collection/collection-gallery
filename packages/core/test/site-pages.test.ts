/**
 * The site's own pages (PUB-12): defaults with tokens filled in, the owner's
 * saved text, restoring the default, and the All rights reserved variant of
 * "Using my photos".
 */
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { listPages, resetPage, savePage } from '../src/admin/pages.ts';
import { LICENSE_INFO } from '../src/licenses.ts';
import { getPublicPage } from '../src/public/pages.ts';
import { ACTOR, count } from './db-helpers.ts';

const SITE = { owner: 'Pen Name', domain: 'example.org', license: LICENSE_INFO['cc-by-nc'] };

describe('site pages (PUB-12)', () => {
  it('show the default text with the pen name, address and licence filled in', async () => {
    const page = await getPublicPage(env.DB, 'using-photos', SITE);
    expect(page.updatedAt).toBeNull();
    expect(page.body).toContain('Photo: Pen Name / example.org');
    expect(page.body).toContain('[CC BY-NC 4.0](https://creativecommons.org/licenses/by-nc/4.0/)');
    expect(page.body).not.toMatch(/\{(owner|domain|license|licenseUrl)\}/);
    expect(page.description.length).toBeLessThanOrEqual(155);
  });

  it('"Using my photos" grants a revocable permission when the default is All rights reserved', async () => {
    const page = await getPublicPage(env.DB, 'using-photos', {
      ...SITE,
      license: LICENSE_INFO.arr,
    });
    expect(page.body).toContain('Sharing is welcome');
    expect(page.body).toContain('all rights reserved');
    expect(page.body).toContain('withdraw this permission');
    expect(page.body).toContain('Photo: Pen Name / example.org');
  });

  it("show the owner's saved text, and the default again after a restore", async () => {
    const audits = await count('audit_log', "action LIKE 'page.%'");
    await savePage(env.DB, 'about', { title: 'About me', body: 'Hello from {owner}.' }, ACTOR);
    const saved = await getPublicPage(env.DB, 'about', SITE);
    expect(saved).toMatchObject({ title: 'About me', body: 'Hello from Pen Name.' });
    expect(saved.updatedAt).not.toBeNull();
    expect((await listPages(env.DB, false)).find((p) => p.slug === 'about')?.isDefault).toBe(false);

    await resetPage(env.DB, 'about', ACTOR);
    expect((await getPublicPage(env.DB, 'about', SITE)).title).toBe('About');
    expect(await count('audit_log', "action LIKE 'page.%'")).toBe(audits + 2);
  });

  it('refuse unknown pages and bad input', async () => {
    await expect(savePage(env.DB, 'contact', { title: 'x', body: '' }, ACTOR)).rejects.toThrow();
    await expect(savePage(env.DB, 'about', { title: '  ', body: '' }, ACTOR)).rejects.toThrow();
    await expect(
      savePage(env.DB, 'about', { title: 'x', body: 'y'.repeat(20_001) }, ACTOR),
    ).rejects.toThrow();
    await expect(resetPage(env.DB, '../settings', ACTOR)).rejects.toThrow();
  });
});
