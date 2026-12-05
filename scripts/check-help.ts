/**
 * Checks the owner's handbook (docs/guide/, shown in the admin under Help,
 * D-88): every page starts with "# Title", every link to another page points
 * at a page that exists, every page is listed on the contents page, and no
 * page uses Markdown the restricted renderer can't show (nested lists, code
 * spans). Part of `npm run lint`.
 */
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

const DIR = path.join(import.meta.dirname, '..', 'docs', 'guide');
const pages = readdirSync(DIR).filter((f) => f.endsWith('.md'));
const names = new Set(pages.map((f) => f.replace(/\.md$/, '')));
const problems: string[] = [];

for (const file of pages) {
  const text = readFileSync(path.join(DIR, file), 'utf8').replace(/\r\n?/g, '\n');
  const lines = text.split('\n');
  if (!lines[0]?.startsWith('# ')) problems.push(`${file}: the first line must be "# Title"`);
  for (const m of text.matchAll(/\]\(([^)\s]+)\)/g)) {
    const target = m[1] ?? '';
    if (/^https?:\/\//.test(target)) continue;
    const page = /^([a-z0-9-]+)\.md(#[a-z0-9-]+)?$/.exec(target);
    if (!page) problems.push(`${file}: link "${target}" should be "page.md" or https://…`);
    else if (!names.has(page[1] ?? '')) problems.push(`${file}: link to missing page "${target}"`);
  }
  lines.forEach((l, i) => {
    if (/^\s{2,}[-*] |^\s{2,}\d+\. /.test(l))
      problems.push(`${file}:${i + 1}: nested lists aren't shown`);
    if (l.includes('`'))
      problems.push(`${file}:${i + 1}: code spans aren't shown; use quotation marks`);
  });
}
const index = readFileSync(path.join(DIR, 'index.md'), 'utf8');
for (const n of names) {
  if (n !== 'index' && !index.includes(`(${n}.md)`)) {
    problems.push(`index.md: "${n}.md" isn't on the contents page`);
  }
}

if (problems.length) {
  for (const p of problems) console.error(p);
  process.exit(1);
}
console.log(`Help: ${pages.length} pages, links and contents OK.`);
