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
 * Feed fragments loaded ahead of time don't count until they're shown.
 */

const sent = new Set<string>();

function send(fields: Record<string, string>): void {
  if (!('sendBeacon' in navigator)) return;
  navigator.sendBeacon('/beacon', new URLSearchParams(fields));
}

/** An item was seen (call once it has been on screen for a second). */
export function countView(slug: string | undefined): void {
  if (!slug || sent.has(slug)) return;
  sent.add(slug);
  send({ k: 'view', s: slug });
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
  send({ k: 'visit', r: host });
}

let started = false;
/** Called once by every page (through the layout). */
export function startBeacon(): void {
  if (started) return;
  started = true;
  countVisit();
}
