// TEMPORARY probe (removed before review): the old test's steps, with what the page did and when.
import { test } from './test.ts';
import { PUBLIC } from './helpers.ts';
import { PUBLIC_SLUGS } from './seed-data.ts';

for (let i = 0; i < 6; i++) {
  test(`probe ${i}`, async ({ page }, info) => {
    const t0 = Date.now();
    const log: string[] = [];
    await page.addInitScript(() => {
      const say = (s: string) => console.log(`DIAG ${Math.round(performance.now())} ${s}`);
      const send = navigator.sendBeacon.bind(navigator);
      navigator.sendBeacon = (url, data) => {
        const ok = send(url, data);
        say(`sendBeacon ${String(data)} ${ok}`);
        return ok;
      };
      const Real = IntersectionObserver;
      window.IntersectionObserver = class extends Real {
        constructor(cb: IntersectionObserverCallback, o?: IntersectionObserverInit) {
          super((entries, ob) => {
            for (const e of entries)
              if (o?.rootMargin?.startsWith('-45%'))
                say(`observer ${(e.target as HTMLElement).dataset['slug']} ${e.isIntersecting}`);
            cb(entries, ob);
          }, o);
        }
      };
      for (const t of ['load', 'pagehide', 'visibilitychange'])
        addEventListener(t, () => say(`${t} ${document.visibilityState}`), true);
    });
    page.on('console', (m) => {
      if (m.text().startsWith('DIAG')) log.push(`[${Date.now() - t0}] ${m.text().slice(5)}`);
    });
    page.on('request', (r) => {
      if (new URL(r.url()).pathname === '/beacon')
        log.push(`[${Date.now() - t0}] REQUEST ${r.postData()}`);
    });
    await page.goto(`${PUBLIC}/item/${PUBLIC_SLUGS[0]}`);
    log.push(`[${Date.now() - t0}] goto returned`);
    await page.waitForTimeout(1_600);
    log.push(`[${Date.now() - t0}] leaving`);
    await page.goto(`${PUBLIC}/about`);
    await page.waitForTimeout(2_000);
    console.log(`PROBE ${info.title} w${info.workerIndex} | ${log.join(' | ')}`);
  });
}
