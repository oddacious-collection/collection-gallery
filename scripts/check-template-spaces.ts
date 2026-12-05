/**
 * Part of `npm run lint` (owner report 2026-12-01: "ordownload"). Astro drops
 * the space at a line break between text and an inline element, so
 *
 *     ...from a spreadsheet:
 *     <a href="/items/sheet">Spreadsheet</a>
 *
 * renders as "spreadsheet:Spreadsheet". This finds text lines followed by a
 * line that starts with an inline element (or an inline element's closing tag
 * followed by a text line) in every .astro template. The fix is an explicit
 * {' '} at the end of the first line.
 */
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

const ROOTS = ['apps/admin/src', 'apps/public/src'];
const INLINE = '(a|strong|em|code|span|kbd|abbr|b|i)';
const startsInline = new RegExp(`^\\s*<${INLINE}[\\s>]`);
const endsInline = new RegExp(`</${INLINE}>\\s*$`);

function* templates(dir: string): Generator<string> {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) yield* templates(p);
    else if (p.endsWith('.astro')) yield p;
  }
}

const problems: string[] = [];
for (const root of ROOTS) {
  for (const file of templates(root)) {
    const lines = readFileSync(file, 'utf8').split('\n');
    // Skip the frontmatter (between the first two '---' lines).
    let start = 0;
    if (lines[0]?.trim() === '---') {
      const end = lines.indexOf('---', 1);
      start = end < 0 ? 0 : end + 1;
    }
    let inScript = false;
    for (let i = start + 1; i < lines.length; i++) {
      const prev = lines[i - 1] ?? '';
      const cur = lines[i] ?? '';
      if (/<(script|style)[\s>]/i.test(prev)) inScript = true;
      if (/<\/(script|style)\b/i.test(prev)) inScript = false;
      if (inScript) continue;
      const prevIsText =
        /[\p{L}\p{N},.:;!?)’'"–-]\s*$/u.test(prev) &&
        !/[>}]\s*$/.test(prev) &&
        !/^\s*(\/\/|\*|\/\*)/.test(prev);
      if (startsInline.test(cur) && prevIsText) {
        problems.push(`${file}:${i}: text then a link/inline element on the next line`);
      }
      if (endsInline.test(prev) && /^\s*[\p{L}\p{N}(“"‘']/u.test(cur)) {
        problems.push(`${file}:${i}: an inline element then text on the next line`);
      }
    }
  }
}

if (problems.length > 0) {
  console.error(
    `Missing spaces: Astro drops the space at these line breaks. End the first line with {' '}.\n${problems.join('\n')}`,
  );
  process.exit(1);
}
console.log('Template spaces OK.');
