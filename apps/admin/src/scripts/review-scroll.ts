/**
 * The review scroll's "Load more" (pages/review/scroll.astro). Without this
 * script the page has plain "Next page" links; with it, the link becomes a
 * button that appends the next page's cards in place, so the scroll doesn't
 * jump and marks already made stay on screen.
 *
 * The next page is read as a document by XMLHttpRequest (responseType
 * "document"), which parses HTML without running its scripts and isn't a
 * Trusted Types sink, so the admin's CSP stays as it is (no HTML strings
 * are ever turned into markup here). Cards are moved over with adoptNode.
 *
 * Markup contract:
 *
 *   <ol data-scroll-list> <li data-scroll-card id="item-ID">…</li> … </ol>
 *   <nav data-scroll-more> <a data-load-more href="?page=2">Next page</a> </nav>
 *   <p data-scroll-status role="status"></p>
 */

function fetchDocument(url: string): Promise<Document> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('GET', url);
    xhr.responseType = 'document';
    xhr.onload = () => {
      const doc = xhr.responseXML;
      if (xhr.status === 200 && doc) resolve(doc);
      else reject(new Error(String(xhr.status)));
    };
    xhr.onerror = () => reject(new Error('network'));
    xhr.send();
  });
}

const list = document.querySelector<HTMLElement>('[data-scroll-list]');
const nav = document.querySelector<HTMLElement>('[data-scroll-more]');
const status = document.querySelector<HTMLElement>('[data-scroll-status]');
let link = nav?.querySelector<HTMLAnchorElement>('a[data-load-more]') ?? null;

if (list && nav && link) {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = 'Load more';
  link.hidden = true;
  nav.appendChild(button);

  button.addEventListener('click', () => {
    if (!link) return;
    // Same-origin admin pages only: the link is the page's own next page.
    const next = new URL(link.href, window.location.href);
    if (next.origin !== window.location.origin) return;
    button.setAttribute('aria-busy', 'true');
    button.disabled = true;
    fetchDocument(next.href)
      .then((doc) => {
        let added = 0;
        let first: HTMLElement | null = null;
        for (const card of Array.from(doc.querySelectorAll<HTMLElement>('[data-scroll-card]'))) {
          // An item already shown (the list changed meanwhile) isn't added twice.
          if (card.id && document.getElementById(card.id)) continue;
          const moved = document.adoptNode(card);
          list.appendChild(moved);
          first ??= moved;
          added += 1;
        }
        const after = doc.querySelector<HTMLAnchorElement>('[data-scroll-more] a[data-load-more]');
        if (after && link) {
          link.href = after.getAttribute('href') ?? '';
        } else {
          link = null;
          button.remove();
          // The button had the focus: give it to the first new card's title.
          first?.querySelector<HTMLElement>('h2 a')?.focus();
        }
        if (status) {
          status.textContent = added
            ? `${added} more item${added === 1 ? '' : 's'} added below.`
            : 'No more items.';
          if (!link) status.textContent += ' That was the last page.';
        }
      })
      .catch(() => {
        if (status) {
          status.textContent =
            "The next page couldn't be loaded. Try again, or reload if your session expired.";
        }
      })
      .finally(() => {
        button.removeAttribute('aria-busy');
        button.disabled = false;
      });
  });
}
