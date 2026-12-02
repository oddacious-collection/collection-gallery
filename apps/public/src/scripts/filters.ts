/**
 * A search box over the filter panel's tag list (D-82). Without JavaScript
 * every tag is listed (most used first) and the box stays hidden. Page memory
 * only: no storage, no cookies.
 */
for (const box of Array.from(document.querySelectorAll('[data-tag-filter]'))) {
  const input = box.querySelector('[data-tag-search]');
  if (!(input instanceof HTMLInputElement)) continue;
  const more = box.querySelector('details');
  input.hidden = false;
  input.addEventListener('input', () => {
    const q = input.value.trim().toLowerCase();
    for (const li of Array.from(box.querySelectorAll('[data-tag-name]'))) {
      if (!(li instanceof HTMLElement)) continue;
      li.hidden = q !== '' && !(li.dataset['tagName'] ?? '').includes(q);
    }
    // Matches among the less-used tags are shown too.
    if (more && q) more.open = true;
  });
}
