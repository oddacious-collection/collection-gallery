/**
 * The "Surprise me" spin (PUB-09, D-83): a half-second flicker through a few
 * covers already on the page, then the link is followed. Skipped when the
 * visitor's device asks for reduced motion, and without JavaScript the link
 * simply works. Same-origin images only; no storage, no cookies.
 */
const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const SPIN_MS = 500;
const STEP_MS = 80;

function covers(): string[] {
  const seen = new Set<string>();
  for (const img of Array.from(document.querySelectorAll('main img'))) {
    if (img instanceof HTMLImageElement && img.currentSrc) seen.add(img.currentSrc);
    if (seen.size >= 8) break;
  }
  return [...seen];
}

document.addEventListener('click', (e) => {
  const link = e.target instanceof Element ? e.target.closest('a[data-surprise]') : null;
  if (!(link instanceof HTMLAnchorElement)) return;
  if (reduceMotion || e.defaultPrevented || e.button !== 0) return;
  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  const srcs = covers();
  if (srcs.length < 2) return;
  e.preventDefault();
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
    window.location.assign(link.href);
  }, SPIN_MS);
});
