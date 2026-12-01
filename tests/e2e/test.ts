/**
 * The Playwright `test` every e2e spec uses: the standard one, plus every
 * page silenced. Test videos have sound and loop, so local runs beeped
 * through the speakers (2026-12-01).
 *
 * Every audio or video element is set to volume 0 as soon as it exists,
 * whether a script creates it or it arrives in the page's HTML. Volume 0 is
 * not `muted`, which is what the player tests check. The one volumechange
 * event this fires is stopped before any listener of the page sees it (the
 * player would take it for the visitor pressing mute).
 */
import { test as base } from '@playwright/test';

export { expect } from '@playwright/test';

function silenceMedia(): void {
  const quiet = (el: HTMLMediaElement) => {
    if (el.volume === 0) return;
    el.addEventListener('volumechange', (e) => e.stopImmediatePropagation(), { once: true });
    el.volume = 0;
  };
  const create = Document.prototype.createElement;
  Document.prototype.createElement = function (
    this: Document,
    tag: string,
    options?: ElementCreationOptions,
  ) {
    const el = create.call(this, tag, options);
    if (el instanceof HTMLMediaElement) quiet(el);
    return el;
  } as typeof Document.prototype.createElement;
  // Elements from the HTML: caught as the parser inserts them, before the
  // page's own (deferred) scripts run.
  new MutationObserver((records) => {
    for (const r of records) {
      for (const node of r.addedNodes) {
        if (node instanceof HTMLMediaElement) quiet(node);
        else if (node instanceof Element)
          node.querySelectorAll<HTMLMediaElement>('audio, video').forEach(quiet);
      }
    }
  }).observe(document, { childList: true, subtree: true });
}

export const test = base.extend<{ silence: undefined }>({
  silence: [
    async ({ context }, use) => {
      await context.addInitScript(silenceMedia);
      await use(undefined);
    },
    { auto: true },
  ],
});
