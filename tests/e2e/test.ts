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
import { createHash } from 'node:crypto';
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

/**
 * Each test is its own visitor (D-105): the per-visitor limits count by the
 * connecting address, and every test would otherwise be one visitor
 * (localhost) across three browsers running at once. Locally the Worker
 * takes `cf-connecting-ip` from the request; on Cloudflare it is set by the
 * edge and can't be chosen by a client. Addresses come from 198.18.0.0/15
 * (reserved for testing), derived from the test, browser and retry.
 */
export function testVisitorIp(key: string): string {
  const h = createHash('sha256').update(key).digest();
  return `198.${18 + ((h[0] ?? 0) & 1)}.${h[1] ?? 0}.${h[2] ?? 0}`;
}

export const test = base.extend<{ silence: undefined }>({
  extraHTTPHeaders: async ({ extraHTTPHeaders }, use, testInfo) => {
    const key = `${testInfo.testId}|${testInfo.project.name}|${testInfo.retry}|${testInfo.repeatEachIndex}`;
    await use({ ...extraHTTPHeaders, 'cf-connecting-ip': testVisitorIp(key) });
  },
  silence: [
    async ({ context }, use) => {
      await context.addInitScript(silenceMedia);
      await use(undefined);
    },
    { auto: true },
  ],
});
