/**
 * "Surprise me" (PUB-09, D-83). The script first asks the site where the
 * surprise is (following the shuffle's own steps, `lib/surprise.ts`). If the
 * visitor is limited, they stay on the page they're looking at and a short
 * notice beside the button says to try again later (owner's requests,
 * 2026-12-03: no bare page; the notice where they're already looking).
 * Otherwise a half-second flicker through a few covers already on the page
 * (skipped when the device asks for reduced motion), then the item opens.
 * Without JavaScript, or opening in a new tab, the link simply works.
 * Same-origin requests and images only; no storage, no cookies.
 */
const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const SPIN_MS = 500;
const STEP_MS = 80;
const NOTICE_MS = 6000;
const LIMITED_TEXT = 'Too many surprises right now. Please try again later.';

function covers(): string[] {
  const seen = new Set<string>();
  for (const img of Array.from(document.querySelectorAll('main img'))) {
    if (img instanceof HTMLImageElement && img.currentSrc) seen.add(img.currentSrc);
    if (seen.size >= 8) break;
  }
  return [...seen];
}

type Answer = { go: string } | { limited: true } | { fallback: true };

/** Where the surprise is, following /shuffle → /shuffle/{code} → the item. */
async function ask(href: string): Promise<Answer> {
  let url = href;
  for (let hop = 0; hop < 3; hop++) {
    const res = await fetch(url, {
      headers: { 'x-cg-surprise': '1' },
      // The browser's default (same-origin). The public site sets no cookies,
      // so in production nothing is sent; on staging this carries the Access
      // sign-in, without which Access turns the request away and the script
      // fell back to opening the page (owner's report, 2026-12-03).
      cache: 'no-store',
    });
    if (res.status === 429) return { limited: true };
    if (!res.ok) return { fallback: true };
    const data = (await res.json().catch(() => null)) as { location?: unknown } | null;
    const next = typeof data?.location === 'string' ? data.location : '';
    // Only a path on this site.
    if (!next.startsWith('/') || next.startsWith('//')) return { fallback: true };
    if (!next.startsWith('/shuffle/')) return { go: next };
    url = next;
  }
  return { fallback: true };
}

let noticeTimer = 0;
/** The notice goes right beside the button that was pressed, where the visitor is looking. */
function showLimited(link: HTMLAnchorElement): void {
  for (const old of Array.from(document.querySelectorAll('.surprise-notice'))) {
    if (old.previousElementSibling !== link) old.remove();
  }
  let box = link.nextElementSibling;
  if (!(box instanceof HTMLElement) || !box.classList.contains('surprise-notice')) {
    box = document.createElement('span');
    box.className = 'surprise-notice';
    box.setAttribute('role', 'status');
    link.insertAdjacentElement('afterend', box);
  }
  const notice = box as HTMLElement;
  notice.hidden = false;
  // Set after the element is in the page, so screen readers announce it.
  notice.textContent = '';
  window.requestAnimationFrame(() => {
    notice.textContent = LIMITED_TEXT;
  });
  window.clearTimeout(noticeTimer);
  noticeTimer = window.setTimeout(() => {
    notice.hidden = true;
  }, NOTICE_MS);
}

function spinThenGo(to: string): void {
  const srcs = covers();
  if (reduceMotion || srcs.length < 2) {
    window.location.assign(to);
    return;
  }
  const spin = document.createElement('div');
  spin.className = 'spin';
  spin.setAttribute('role', 'status');
  spin.setAttribute('aria-label', 'Picking a surprise');
  const img = document.createElement('img');
  img.alt = '';
  spin.appendChild(img);
  document.body.appendChild(spin);
  let i = 0;
  const timer = window.setInterval(() => {
    img.src = srcs[i % srcs.length] ?? '';
    i++;
  }, STEP_MS);
  window.setTimeout(() => {
    window.clearInterval(timer);
    window.location.assign(to);
  }, SPIN_MS);
}

let busy = false;
document.addEventListener('click', (e) => {
  const link = e.target instanceof Element ? e.target.closest('a[data-surprise]') : null;
  if (!(link instanceof HTMLAnchorElement)) return;
  if (e.defaultPrevented || e.button !== 0) return;
  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  e.preventDefault();
  if (busy) return;
  busy = true;
  link.setAttribute('aria-busy', 'true');
  void ask(link.href)
    .catch((): Answer => ({ fallback: true }))
    .then((answer) => {
      if ('limited' in answer) showLimited(link);
      else if ('go' in answer) {
        spinThenGo(answer.go);
        return;
      } else window.location.assign(link.href);
      busy = false;
      link.removeAttribute('aria-busy');
    });
});

// Back to this page from the item (the browser's back/forward cache): ready
// for another surprise, no spinner left over.
window.addEventListener('pageshow', () => {
  busy = false;
  for (const el of Array.from(document.querySelectorAll('.spin'))) el.remove();
  for (const el of Array.from(document.querySelectorAll('a[data-surprise][aria-busy]'))) {
    el.removeAttribute('aria-busy');
  }
});
