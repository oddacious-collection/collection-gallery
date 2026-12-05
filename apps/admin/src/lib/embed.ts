/**
 * The copy-paste code for showing an item or a category on another website
 * (PUB-13). The iframe loads our /embed/ page, which is the only kind of page
 * other sites may frame.
 */
const attr = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function embedSnippet(
  publicOrigin: string,
  kind: 'item' | 'category',
  slug: string,
  title: string,
): string {
  const src = new URL(`/embed/${kind}/${encodeURIComponent(slug)}`, publicOrigin).href;
  const height = kind === 'item' ? 520 : 420;
  return `<iframe src="${attr(src)}" title="${attr(title)}" width="420" height="${height}" loading="lazy" style="border:0;max-width:100%"></iframe>`;
}
