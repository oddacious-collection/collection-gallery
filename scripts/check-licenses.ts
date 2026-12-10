/**
 * Licence check (owner request 2026-12-01): every npm package the project
 * uses, from npm's own CycloneDX SBOM (the same source as scripts/sbom.ts),
 * must carry an allowed licence. Development packages are checked too: some
 * (mediabunny, @jsquash/webp) are bundled into the admin's browser code.
 *
 *   node scripts/check-licenses.ts
 *
 * Allowed: permissive licences, and MPL-2.0 (file-level copyleft: only changes
 * to the MPL files themselves would have to be shared, and we change none).
 * Anything else (GPL, LGPL, AGPL, SSPL, unknown) fails, unless the package is
 * listed in EXCEPTIONS with the reason it's safe. Our own workspace packages
 * (version 0.0.0, no licence) are skipped.
 */
import { execSync } from 'node:child_process';
import path from 'node:path';

const ROOT = path.join(import.meta.dirname, '..');

const ALLOWED = new Set([
  'MIT',
  // MIT without the attribution clause (postal-mime): more permissive than MIT.
  'MIT-0',
  'ISC',
  'Apache-2.0',
  'BSD-2-Clause',
  'BSD-3-Clause',
  '0BSD',
  'BlueOak-1.0.0',
  'CC0-1.0',
  'CC-BY-4.0',
  'Unlicense',
  'Python-2.0',
  'MPL-2.0',
]);

/** Packages outside ALLOWED, each with why it's acceptable. Keep this short. */
const EXCEPTIONS: Array<{ prefix: string; reason: string }> = [
  {
    // libvips (LGPL-3.0) inside sharp's prebuilt binaries, one package per
    // platform in the lockfile. A build-time image tool (Astro): it runs on the
    // developer's machine and in CI, never ships to a browser or a Worker, and
    // we neither modify nor redistribute it.
    prefix: '@img/sharp-',
    reason: 'build-time only (Astro image tooling), never shipped',
  },
  {
    // Sentry's CLI (FSL-1.1, source-available, becomes Apache-2.0 after two
    // years), pulled in by Lighthouse's error reporting in tools/lighthouse.
    // It only runs in the manual Lighthouse workflow (error reporting off),
    // never ships, and FSL allows any use that isn't a competing product.
    prefix: 'sentry',
    reason: 'tools/lighthouse only (CI audit tool), never shipped; FSL permits this use',
  },
  {
    // Fonts under the SIL Open Font License 1.1 (Fraunces for headings,
    // D-167). OFL allows using, bundling and serving the font with any
    // software; it only forbids selling the font on its own and reusing its
    // reserved name for a modified version. We serve it unmodified.
    prefix: '@fontsource/',
    reason: 'font (OFL-1.1): free to embed and serve unmodified',
  },
];

/** Every lockfile checked: the project's, and the separate Lighthouse tool's (M7 step 8). */
const LOCKFILE_DIRS = [ROOT, path.join(ROOT, 'tools/lighthouse')];

interface Component {
  name: string;
  group?: string;
  version: string;
  licenses?: Array<{ license?: { id?: string; name?: string }; expression?: string }>;
}

/** Every licence named by a component (SPDX ids, or the ids inside an expression). */
function licencesOf(c: Component): string[] {
  const out: string[] = [];
  for (const l of c.licenses ?? []) {
    if (l.license?.id) out.push(l.license.id);
    else if (l.license?.name) out.push(l.license.name);
    else if (l.expression) out.push(l.expression);
  }
  return out;
}

/** "MIT OR Apache-2.0" passes if either side is allowed; "A AND B" needs both. */
function allowed(expr: string): boolean {
  const e = expr.replace(/[()]/g, ' ').trim();
  if (/\s+OR\s+/.test(e)) return e.split(/\s+OR\s+/).some((p) => allowed(p));
  if (/\s+AND\s+/.test(e)) return e.split(/\s+AND\s+/).every((p) => allowed(p));
  return ALLOWED.has(e);
}

const components = LOCKFILE_DIRS.flatMap(
  (cwd) =>
    (
      JSON.parse(
        execSync('npm sbom --sbom-format cyclonedx --sbom-type application --package-lock-only', {
          cwd,
          encoding: 'utf8',
          maxBuffer: 64 * 1024 * 1024,
        }),
      ) as { components?: Component[] }
    ).components ?? [],
);

const problems: string[] = [];
let checked = 0;
for (const c of components) {
  const name = c.group ? `${c.group}/${c.name}` : c.name;
  const ls = licencesOf(c);
  if (ls.length === 0 && c.version === '0.0.0') continue; // our own packages
  checked++;
  if (EXCEPTIONS.some((x) => name.startsWith(x.prefix))) continue;
  if (ls.length === 0) problems.push(`${name}@${c.version}: no licence listed`);
  else if (!ls.every(allowed)) problems.push(`${name}@${c.version}: ${ls.join(' / ')}`);
}

if (problems.length > 0) {
  console.error(
    `Licence check failed. These need a decision (replace the package, or add an exception with the reason in scripts/check-licenses.ts):\n  ${problems.join('\n  ')}`,
  );
  process.exit(1);
}
console.log(`Licences OK: ${checked} packages, all permissive or MPL-2.0 (or a listed exception).`);
