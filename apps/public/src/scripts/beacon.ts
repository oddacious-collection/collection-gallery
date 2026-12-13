/**
 * The view and visit beacon (ANL-01, ANL-04; M6 step 3). First-party only:
 * navigator.sendBeacon to this site's /beacon, no cookies, no storage, no
 * identifiers. What a visitor's browser sends:
 *
 * - once per page load, if the page was opened from another site, that
 *   site's host name (never the address of the page they came from), or
 *   nothing if there was none (a "visit");
 * - an item's slug when it has been on screen for a second ("view"), at most
 *   once per item per page load.
 *
 * Batched (Train 8): what is seen waits up to five seconds and goes out in
 * one beacon, or at once when the page is hidden or left. Held in this
 * page's memory only (nothing stored), so it is the same data, sent less
 * often.
 *
 * Feed fragments loaded ahead of time don't count until they're shown.
 */

const sent = new Set<string>();

/** Seen since the last beacon: item slugs, and the visit (a host, '' for none) if not yet sent. */
let views: string[] = [];
let visit: string | null = null;
let timer: number | undefined;

/** One beacon every few seconds at most, carrying everything since the last (Train 8). */
const BATCH_MS = 5_000;
/** The server reads at most this many views a beacon (analytics.ts BEACON_MAX_VIEWS). */
const MAX_VIEWS = 20;

/** Sends what's waiting, now: on the timer, and when the page is hidden or left. */
function flush(): void {
  window.clearTimeout(timer);
  timer = undefined;
  if (!('sendBeacon' in navigator)) {
    views = [];
    visit = null;
    return;
  }
  while (views.length > 0 || visit !== null) {
    const fields = new URLSearchParams({ k: 'b' });
    if (visit !== null) fields.set('r', visit);
    for (const slug of views.slice(0, MAX_VIEWS)) fields.append('s', slug);
    views = views.slice(MAX_VIEWS);
    visit = null;
    navigator.sendBeacon('/beacon', fields);
  }
}

function later(): void {
  timer ??= window.setTimeout(flush, BATCH_MS);
}

/** An item was seen (call once it has been on screen for a second). */
export function countView(slug: string | undefined): void {
  if (!slug || sent.has(slug)) return;
  sent.add(slug);
  views.push(slug);
  later();
}

const SECOND = 1_000;

/**
 * Counts a view for each `article[data-slug]` that stays across the middle
 * of the screen for a second (the item being looked at, however tall it is;
 * the feed picks its current item the same way). Returns the observer, so a
 * feed can watch articles it adds later.
 */
export function watchViews(root: Element | Document = document): IntersectionObserver {
  const timers = new Map<Element, number>();
  const observer = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        const el = e.target as HTMLElement;
        if (e.isIntersecting) {
          if (timers.has(el)) continue;
          timers.set(
            el,
            window.setTimeout(() => {
              timers.delete(el);
              countView(el.dataset['slug']);
              observer.unobserve(el);
            }, SECOND),
          );
        } else {
          window.clearTimeout(timers.get(el));
          timers.delete(el);
        }
      }
    },
    { rootMargin: '-45% 0px -45% 0px' },
  );
  root.querySelectorAll('article[data-slug]').forEach((a) => observer.observe(a));
  return observer;
}

/** Once per page load: where this visit came from (another site's host, or none). */
function countVisit(): void {
  let host: string;
  try {
    host = document.referrer ? new URL(document.referrer).hostname : '';
  } catch {
    host = '';
  }
  // Moving around the site itself isn't a visit.
  if (host === location.hostname) return;
  // Hidden pre-rendered pages wait until they're actually shown.
  if (document.visibilityState === 'hidden') {
    document.addEventListener('visibilitychange', countVisit, { once: true });
    return;
  }
  visit = host;
  later();
}

let started = false;
/** Called once by every page (through the layout). */
export function startBeacon(): void {
  if (started) return;
  started = true;
  // Whatever is waiting goes out when the visitor switches away or leaves
  // (sendBeacon is made for exactly this: it survives the page closing).
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flush();
  });
  window.addEventListener('pagehide', flush);
  countVisit();
}
