/**
 * M5 step 2: licences (RGT-01–03) and the Settings page (ADM-15).
 */
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { createCategory, updateCategory } from '../src/admin/categories.ts';
import { createItem, setItemCategories, setItemStatus, updateItem } from '../src/admin/items.ts';
import { getSettings, updateSettings, watermarkLine } from '../src/admin/settings.ts';
import { LICENSE_INFO, mostRestrictive, resolveLicense } from '../src/licenses.ts';
import { getPublicItemDetail } from '../src/public/catalog.ts';
import { getPublicSettings } from '../src/public/index.ts';
import { ACTOR, count, insertMedia } from './db-helpers.ts';

let n = 0;
const uniq = (s: string) => `${s} ${++n}`;
const DEFAULTS = { ownerName: 'Insignificant Nobody' };

async function publicItemIn(categoryIds: string[]) {
  const item = await createItem(env.DB, { title: uniq('Licence item') }, ACTOR);
  await setItemCategories(env.DB, item.id, categoryIds, ACTOR);
  await insertMedia(item.id);
  await setItemStatus(env.DB, item.id, 'public', ACTOR);
  return item;
}
const licenseOf = async (slug: string) => (await getPublicItemDetail(env.DB, slug))?.license.code;

describe('licence resolution (RGT-02)', () => {
  it('override, else the most restrictive category licence, else the site default', () => {
    expect(resolveLicense('cc-by', ['arr'], 'cc-by-nc')).toBe('cc-by');
    expect(resolveLicense(null, ['cc-by', 'cc-by-nc-nd', null], 'cc-by-nc')).toBe('cc-by-nc-nd');
    // A category without a licence counts as the site default.
    expect(resolveLicense(null, ['cc-by', null], 'cc-by-nc-sa')).toBe('cc-by-nc-sa');
    expect(resolveLicense(null, [], null)).toBe('cc-by-nc');
    expect(resolveLicense('nonsense', [], 'also-nonsense')).toBe('cc-by-nc');
    expect(mostRestrictive(['cc-by', 'arr', 'cc-by-nc'])).toBe('arr');
    expect(LICENSE_INFO.arr.url).toBeNull();
  });

  it('public items carry the effective licence, inherited down the category tree', async () => {
    const books = await createCategory(
      env.DB,
      { name: uniq('Books'), defaultLicense: 'arr' },
      ACTOR,
    );
    const novels = await createCategory(
      env.DB,
      { name: uniq('Novels'), parentId: books.id },
      ACTOR,
    );
    const rocks = await createCategory(env.DB, { name: uniq('Rocks') }, ACTOR);

    const novel = await publicItemIn([novels.id]);
    expect(await licenseOf(novel.slug)).toBe('arr'); // from the parent

    const rock = await publicItemIn([rocks.id]);
    expect(await licenseOf(rock.slug)).toBe('cc-by-nc'); // site default (RGT-01)

    const both = await publicItemIn([rocks.id, novels.id]);
    expect(await licenseOf(both.slug)).toBe('arr'); // most restrictive wins

    await updateItem(env.DB, both.id, { licenseOverride: 'cc-by' }, ACTOR);
    expect(await licenseOf(both.slug)).toBe('cc-by'); // the item's own choice wins

    await updateCategory(env.DB, rocks.id, { defaultLicense: 'cc-by-nc-sa' }, ACTOR);
    await updateSettings(env.DB, { defaultLicense: 'cc-by-nc-nd' }, ACTOR);
    expect(await licenseOf(rock.slug)).toBe('cc-by-nc-sa');
    await updateCategory(env.DB, rocks.id, { defaultLicense: null }, ACTOR);
    expect(await licenseOf(rock.slug)).toBe('cc-by-nc-nd'); // the new site default
    await updateSettings(env.DB, { defaultLicense: 'cc-by-nc' }, ACTOR);
  });
});

describe('settings (ADM-15)', () => {
  it('defaults when unset; saves valid values; audits changes', async () => {
    const before = await getSettings(env.DB, DEFAULTS);
    expect(before.ownerName).toBe('Insignificant Nobody');
    expect(before.slideshowSeconds).toBe(6);
    expect(before.watermarkText).toBe('© {owner} · {domain}');

    const audits = await count('audit_log', "action = 'settings.update'");
    const changed = await updateSettings(
      env.DB,
      { siteName: '  Oddacious   Treasures ', slideshowSeconds: '9', watermarkEnabled: false },
      ACTOR,
    );
    expect(changed.sort()).toEqual(['site_name', 'slideshow_seconds', 'watermark_enabled']);
    const after = await getSettings(env.DB, DEFAULTS);
    expect(after.siteName).toBe('Oddacious Treasures');
    expect(after.slideshowSeconds).toBe(9);
    expect(after.watermarkEnabled).toBe(false);
    expect(await count('audit_log', "action = 'settings.update'")).toBe(audits + 1);
    // Saving the same values again changes nothing and logs nothing.
    expect(await updateSettings(env.DB, { siteName: 'Oddacious Treasures' }, ACTOR)).toEqual([]);
    expect(await count('audit_log', "action = 'settings.update'")).toBe(audits + 1);
  });

  it('refuses invalid values, saving none of the batch', async () => {
    const before = await getSettings(env.DB, DEFAULTS);
    for (const bad of [
      { slideshowSeconds: 2, siteName: 'Changed' },
      { slideshowSeconds: 16 },
      { defaultLicense: 'public-domain' },
      { siteName: '   ' },
      { ownerName: 'x'.repeat(101) },
      { unknownKey: 'x' },
    ]) {
      await expect(updateSettings(env.DB, bad, ACTOR)).rejects.toThrow();
    }
    expect(await getSettings(env.DB, DEFAULTS)).toEqual(before);
  });

  it('the public Worker reads only the public keys (INV-1)', async () => {
    await updateSettings(env.DB, { watermarkText: 'SENTINEL-WATERMARK {owner}' }, ACTOR);
    const pub = await getPublicSettings(env.DB);
    expect(Object.keys(pub).every((k) => !k.startsWith('watermark'))).toBe(true);
    expect(JSON.stringify(pub)).not.toContain('SENTINEL');
    await updateSettings(env.DB, { watermarkText: '© {owner} · {domain}' }, ACTOR);
  });

  it('fills the watermark tokens', async () => {
    const s = await getSettings(env.DB, DEFAULTS);
    expect(watermarkLine({ ...s, ownerName: 'Pen' }, 'example.org')).toBe('© Pen · example.org');
  });
});
