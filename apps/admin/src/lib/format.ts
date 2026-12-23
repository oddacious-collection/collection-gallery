/** Small display helpers for admin pages. */

/** "2026-11-23T19:04:05.123Z" → "2026-11-23 19:04 UTC" (empty for null). */
export function shortDateTime(iso: string | null | undefined): string {
  if (!iso) return '';
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;
}

/** Integer cents → "12.50" for an input field (empty for null). */
export function centsToInput(cents: number | null | undefined): string {
  if (cents === null || cents === undefined) return '';
  return (cents / 100).toFixed(2);
}

/** 123456 → "$1,234.56" (prices are USD, D-57). */
export function usd(cents: number | null | undefined): string {
  if (cents === null || cents === undefined) return '';
  return (cents / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' });
}

/** "Fri, Jan 8, 9:47 AM" on the wall clock of `timezone`; the year only when it isn't this one. */
export function whenThere(at: Date, timezone: string, now: Date = new Date()): string {
  const year = (d: Date) => d.toLocaleDateString('en-US', { timeZone: timezone, year: 'numeric' });
  return at.toLocaleString('en-US', {
    timeZone: timezone,
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    ...(year(at) === year(now) ? {} : { year: 'numeric' }),
    hour: 'numeric',
    minute: '2-digit',
  });
}

/** 9 → "9:00 AM"; with minutes, 47 → "9:47 AM". */
export function clockTime(hour: number, minute = 0): string {
  return new Date(Date.UTC(2000, 0, 1, hour, minute)).toLocaleTimeString('en-US', {
    timeZone: 'UTC',
    hour: 'numeric',
    minute: '2-digit',
  });
}

/** What to check before anything goes public: the editor, the review queue and the posting queue. */
export const BEFORE_PUBLISHING =
  'check alt text, and that no faces, addresses, receipts or other personal details are visible in the photos.';

/** Why an item was taken out of the posting queue (D-222). */
export function skipText(reason: string, by: string | null): string {
  if (reason === 'changed') return `Changed by ${by ?? 'someone else'} after you approved it.`;
  const why: Record<string, string> = {
    needs_category: 'It had no category when its turn came.',
    needs_media: 'It had no photo when its turn came.',
    wishlist: 'It was a wishlist entry when its turn came.',
    in_trash: 'It was in the trash when its turn came.',
  };
  return why[reason] ?? 'Posting it failed for a reason the site didn’t expect.';
}

export const STATUS_LABEL = { draft: 'Draft', public: 'Public', private: 'Private' } as const;

export const LICENSE_LABEL: Record<string, string> = {
  'cc-by': 'CC BY 4.0',
  'cc-by-nc': 'CC BY-NC 4.0',
  'cc-by-nc-sa': 'CC BY-NC-SA 4.0',
  'cc-by-nc-nd': 'CC BY-NC-ND 4.0',
  arr: 'All rights reserved',
};
