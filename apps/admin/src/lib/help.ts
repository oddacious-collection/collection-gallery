/**
 * The owner's handbook in the admin (D-88). The pages are the Markdown files
 * in docs/guide/, built into the admin Worker, so the in-app copy and the
 * files in the repository are always the same. Admin only (behind Access).
 *
 * A page is `# Title` on its first line, then restricted Markdown (the same
 * safe renderer as public text, SEC-06). Links to other pages are written as
 * `[Fields](fields.md)`, which works on GitHub too; here they become /help/…
 */
import { markdownToText } from '@cg/core/public';

const files = import.meta.glob('../../../../docs/guide/*.md', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;

export interface HelpPage {
  slug: string;
  title: string;
  /** Markdown, with links to other pages pointing at /help/… */
  body: string;
  /** Lower-case plain text, for search. */
  text: string;
}

const LINK = /\]\(([a-z0-9-]+)\.md(#[a-z0-9-]+)?\)/g;

function load(): Map<string, HelpPage> {
  const out = new Map<string, HelpPage>();
  for (const [file, raw] of Object.entries(files)) {
    const slug = (file.split('/').pop() ?? '').replace(/\.md$/, '');
    const lines = raw.replace(/\r\n?/g, '\n').split('\n');
    const first = lines[0] ?? '';
    const title = first.startsWith('# ') ? first.slice(2).trim() : slug;
    const body = (first.startsWith('# ') ? lines.slice(1) : lines)
      .join('\n')
      .trim()
      .replace(LINK, (_, page: string, hash: string | undefined) =>
        page === 'index' ? `](/help${hash ?? ''})` : `](/help/${page}${hash ?? ''})`,
      );
    out.set(slug, {
      slug,
      title,
      body,
      text: `${title} ${markdownToText(body, 100_000)}`.toLowerCase(),
    });
  }
  return out;
}

const PAGES = load();

export function helpPage(slug: string): HelpPage | null {
  return PAGES.get(slug) ?? null;
}

export interface HelpHit {
  slug: string;
  title: string;
  snippet: string;
}

/**
 * Pages containing every word of the query (2 letters or more), the best
 * first: words in the title count five times. Each hit has a short snippet
 * around the first match.
 */
export function searchHelp(query: string): HelpHit[] {
  const words = query
    .toLowerCase()
    .split(/\s+/)
    .map((w) => w.trim())
    .filter((w) => w.length >= 2)
    .slice(0, 8);
  if (words.length === 0) return [];
  const hits: Array<HelpHit & { score: number }> = [];
  for (const page of PAGES.values()) {
    if (!words.every((w) => page.text.includes(w))) continue;
    const title = page.title.toLowerCase();
    let score = 0;
    for (const w of words) {
      score += title.includes(w) ? 5 : 0;
      score += page.text.split(w).length - 1;
    }
    const plain = `${page.title} ${markdownToText(page.body, 100_000)}`;
    const at = plain.toLowerCase().indexOf(words[0] ?? '');
    const start = Math.max(0, at - 60);
    const snippet = `${start > 0 ? '…' : ''}${plain.slice(start, start + 180).trim()}${plain.length > start + 180 ? '…' : ''}`;
    hits.push({ slug: page.slug, title: page.title, snippet, score });
  }
  return hits
    .sort((a, b) => b.score - a.score || a.title.localeCompare(b.title))
    .map(({ slug, title, snippet }) => ({ slug, title, snippet }));
}
