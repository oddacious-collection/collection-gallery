/**
 * What the leak crawl checks for the sentinel data in sentinels.sql (TST-02).
 * Phase A: toggle ALPHA public, BETA private; phase B: the reverse.
 */
import type { CrawlOptions, Forbidden } from './crawl.ts';

export type Phase = 'a' | 'b';

/** Markers that must never appear on any public surface, in either phase. */
export const SQL_FORBIDDEN: Forbidden[] = [
  { label: 'a SENTINEL marker', value: 'SENTINEL-' },
  { label: 'a sentinel storage key', value: '0sentkey' },
  { label: 'a sentinel internal ID', value: '01SENT', caseSensitive: true },
  { label: 'the sentinel purchase price', value: '987654321' },
  { label: 'the sentinel price as money', value: '9,876,543.21' },
  { label: 'the sentinel valuation', value: '987654322' },
  { label: 'the sentinel currency', value: 'ZQX', caseSensitive: true },
  { label: 'a sentinel admin date', value: '1901-02-03' },
  // D-206: the first-posted-elsewhere date. Only its year (1902) may show.
  { label: 'the sentinel original-post date', value: '1902-03-04' },
  { label: 'the sentinel original-post date, written out', value: 'March 4, 1902' },
  { label: 'the sentinel original-post date, day first', value: '4 March 1902' },
  { label: 'the sentinel original-post date (RSS)', value: '04 Mar 1902' },
  { label: 'a sentinel email', value: '@example.invalid' },
  { label: 'the sentinel admin setting key', value: 'sentinel_admin_setting' },
  { label: 'the sentinel admin field key', value: 'sentinel_admin_field' },
  { label: 'a sentinel referrer', value: 'sentinel-sql-referrer' },
];

const TOGGLE = {
  alpha: { title: 'LEAKTOGGLE-SQL-ALPHA', slug: 'leak-test-toggle-alpha' },
  beta: { title: 'LEAKTOGGLE-SQL-BETA', slug: 'leak-test-toggle-beta' },
};

/**
 * Admin-only pages and downloads that must not exist on the public host:
 * the identical 404, in every run (local, staging, production). The IDs are
 * made up; they exist nowhere.
 */
export const ADMIN_ONLY_404: ReadonlyArray<{ label: string; path: string }> = [
  // The admin-only spreadsheet export (IMP-06) must not exist on the public host.
  { label: 'spreadsheet export (CSV)', path: '/api/items/sheet?format=csv' },
  { label: 'spreadsheet export (JSON)', path: '/api/items/sheet?format=json' },
  { label: 'spreadsheet page', path: '/items/sheet' },
  // The full archive (IMP-07) is admin-only too.
  { label: 'archive page', path: '/archive' },
  // M6: the dashboard, messages, conversations and grants are admin-only.
  { label: 'dashboard', path: '/dashboard' },
  { label: 'dashboard with a range', path: '/dashboard?range=all' },
  { label: 'messages', path: '/messages' },
  { label: 'a conversation', path: '/messages/01SENTJ0000000000000000001' },
  { label: 'grants', path: '/grants' },
  { label: 'a grant', path: '/grants/01SENTH0000000000000000001' },
  {
    label: 'archive download',
    path: '/api/archive?part=1&at=2026-01-01T00:00:00.000Z&fp=0123456789abcdef',
  },
  // The Security page and the security log's CSV download (IP addresses) are admin-only.
  { label: 'security page', path: '/security' },
  {
    label: 'security log download',
    path: '/api/security/export?kind=requests&from=2026-12-01&to=2026-12-07',
  },
];

export function phaseChecks(
  phase: Phase,
): Pick<CrawlOptions, 'forbidden' | 'must404' | 'must200' | 'searches'> {
  const hidden = phase === 'a' ? TOGGLE.beta : TOGGLE.alpha;
  const shown = phase === 'a' ? TOGGLE.alpha : TOGGLE.beta;
  return {
    forbidden: [
      ...SQL_FORBIDDEN,
      { label: `the private toggle item's title (phase ${phase})`, value: hidden.title },
    ],
    must404: [
      ...['draft', 'private', 'wishlist', 'trashed'].map((k) => ({
        label: `sentinel ${k} item page`,
        path: `/item/sentinel-sql-${k}`,
      })),
      { label: 'sentinel draft photo view', path: '/item/sentinel-sql-draft/photo/1' },
      { label: 'sentinel private photo view', path: '/item/sentinel-sql-private/photo/1' },
      { label: 'old slug of a private item', path: '/item/sentinel-sql-private-old-slug' },
      { label: 'category with only hidden items', path: '/category/sentinel-sql-hidden-category' },
      { label: `private toggle item page (phase ${phase})`, path: `/item/${hidden.slug}` },
      // Train 5: "More like this" of anything non-public.
      ...['draft', 'private', 'wishlist', 'trashed'].map((k) => ({
        label: `sentinel ${k} item, more like this`,
        path: `/item/sentinel-sql-${k}/similar`,
      })),
      {
        label: `private toggle item, more like this (phase ${phase})`,
        path: `/item/${hidden.slug}/similar`,
      },
      {
        label: 'old slug of a private item, more like this',
        path: '/item/sentinel-sql-private-old-slug/similar',
      },
      // M5: embeds (PUB-13) and the slideshow (PUB-11) of anything non-public.
      ...['draft', 'private', 'wishlist', 'trashed'].map((k) => ({
        label: `sentinel ${k} item embed`,
        path: `/embed/item/sentinel-sql-${k}`,
      })),
      { label: `private toggle item embed (phase ${phase})`, path: `/embed/item/${hidden.slug}` },
      {
        label: 'embed of a category with only hidden items',
        path: '/embed/category/sentinel-sql-hidden-category',
      },
      {
        label: 'slideshow of a category with only hidden items',
        path: '/slideshow?in=sentinel-sql-hidden-category',
      },
      // Train 2: a subcategory of a public category with only hidden items
      // gets no tile and no pages.
      {
        label: 'subcategory with only hidden items',
        path: '/category/sentinel-sql-hidden-subcategory',
      },
      {
        label: 'embed of a subcategory with only hidden items',
        path: '/embed/category/sentinel-sql-hidden-subcategory',
      },
      ...['a1', 'a2', 'a3', 'd1', 'e1', 'e2'].map((k) => ({
        label: `sentinel private file ${k}`,
        path: `/media/0sentkey0000000000000000${k}`,
      })),
      ...ADMIN_ONLY_404,
    ],
    must200: [
      '/item/leak-test-public-item',
      '/category/leak-test',
      // Train 2: subcategory photo tiles; the private item's photo must never
      // be this tile's cover.
      '/category/leak-test-sub',
      `/item/${shown.slug}`,
      // Train 5, "More like this": the full lists (the item pages link them
      // only past 6 matches). The hidden items share the tag and category
      // tree; only the public toggle item may be listed (the row on the item
      // pages above is scanned with them).
      '/item/leak-test-public-item/similar',
      '/item/leak-test-public-item/similar?view=list',
      `/item/${shown.slug}/similar`,
      // Train 2, "Something completely different" (away=): the crawl never
      // follows /shuffle links, so the walk is checked where it lands: the
      // feed fragments of the "different" lists (their items' pages, in
      // that shuffle, are followed from there). Away from the public
      // category, the draft and wishlist items under the hidden one must
      // not appear; away from the public subcategory, the private item
      // filed in it neither. (Not away from the hidden category: its slug
      // holds the SENTINEL marker, and every link would echo it.)
      '/feed?away=leak-test&shuffle=leaktest&n=1&offset=0&limit=5',
      '/feed?away=leak-test&shuffle=leaktest&n=1&offset=5&limit=5',
      '/feed?away=leak-test-sub&shuffle=leaktest&n=1&offset=0&limit=5',
      '/search?q=leak',
      // M5: the contact form names only public items (D-101/D-102); asking
      // about a hidden one must show nothing of it (scanned like any page).
      '/contact?item=sentinel-sql-private&photo=1',
      '/contact?item=sentinel-sql-draft',
      `/contact?item=${hidden.slug}&photo=1`,
      `/contact?item=${shown.slug}&photo=1`,
      '/contact?about=photo',
      // M6: a like check on a hidden item answers like one on an unknown item
      // (no count, no existence; checked exactly in likes.test.ts).
      '/like?s=sentinel-sql-private',
      '/like?s=sentinel-sql-draft',
      `/like?s=${hidden.slug}`,
    ],
    searches: [
      'sentinel',
      'SENTINEL-SQL-PRIVATE-TITLE',
      'private',
      'draft',
      'wishlist',
      'trashed',
      'hidden',
      'leaktoggle',
      'leak test',
      '987654321',
      'ZQX',
      'counterparty',
      'grantee',
      'inbox',
      // Custom fields and notes (M3, D-78/79/87): retired, admin-only and
      // no-longer-applying values must not be in the search index.
      'retired',
      'unpicked',
      'notes',
    ],
  };
}
