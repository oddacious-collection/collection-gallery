/**
 * Build-output guard (ARC-01, INV-1, SEC-03). Run after `npm run build`.
 *
 * 1. The public Worker bundle must contain nothing admin-only: no Access JWT
 *    handling, no admin config, no private bucket, no admin write paths.
 * 2. The admin Worker bundle must not contain the dev-server Access bypass.
 * 3. No build may ship inline <script> or style="" (CSP has no 'unsafe-inline').
 * 4. Every email binding is limited to one sender address.
 * 5. Both sites ship their third-party notices (D-95), made by the build.
 * 6. The public JavaScript budget (NFR-01): 30 KB gzip per page, the
 *    feed/carousel island excepted (60 KB).
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';

const root = path.join(import.meta.dirname, '..');

function files(dir: string, exts: string[]): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) out.push(...files(full, exts));
    else if (exts.some((e) => name.endsWith(e))) out.push(full);
  }
  return out;
}

const failures: string[] = [];

function forbid(dir: string, exts: string[], patterns: Array<[RegExp, string]>): void {
  const abs = path.join(root, dir);
  for (const file of files(abs, exts)) {
    const text = readFileSync(file, 'utf8');
    for (const [re, why] of patterns) {
      if (re.test(text)) failures.push(`${path.relative(root, file)}: ${why} (${re})`);
    }
  }
}

// 1. Public Worker: no admin code paths.
forbid(
  'apps/public/dist',
  ['.mjs', '.js', '.html'],
  [
    [/cf-access-jwt-assertion/i, 'Access JWT handling in public bundle'],
    [/ADMIN_EMAIL|ACCESS_AUD|ACCESS_TEAM_DOMAIN/, 'admin configuration in public bundle'],
    [/MEDIA_PRIVATE/, 'private media bucket in public bundle'],
    [/x-cg-request/i, 'admin CSRF handling in public bundle'],
    [/CG_DEV_ONLY_ACCESS_BYPASS/, 'dev-only code in public bundle'],
  ],
);

// 2. Admin Worker: the dev bypass must be compiled out.
forbid(
  'apps/admin/dist',
  ['.mjs', '.js'],
  [[/CG_DEV_ONLY_ACCESS_BYPASS/, 'dev-only Access bypass shipped']],
);

// 3. Rendered page templates: no inline scripts/styles (checked again at runtime by e2e).
for (const app of ['public', 'admin']) {
  forbid(
    `apps/${app}/dist/client`,
    ['.html'],
    [
      [/<script(?![^>]*\bsrc=)[^>]*>/i, 'inline <script>'],
      [/\sstyle\s*=/i, 'inline style attribute'],
    ],
  );
}

// 4. Every Worker's email binding may send only from its own site address
//    (least privilege, ASVS V13.2.2): a bug or a compromised Worker can't send
//    as anyone else on the domain.
for (const app of ['public', 'admin', 'mail', 'backup']) {
  const file = `apps/${app}/wrangler.jsonc`;
  const text = readFileSync(path.join(root, file), 'utf8');
  const blocks = [...text.matchAll(/"send_email"\s*:\s*\[\s*(\{[^{}]*\})\s*,?\s*\]/g)];
  if (blocks.length !== (text.match(/"send_email"/g) ?? []).length) {
    failures.push(`${file}: a send_email binding this check can't read (one object per list)`);
  }
  for (const m of blocks) {
    if (!/"allowed_sender_addresses"\s*:\s*\[\s*"[^"]+@[^"]+"\s*,?\s*\]/.test(m[1] ?? '')) {
      failures.push(`${file}: send_email binding without exactly one allowed sender`);
    }
  }
}

// 5. Third-party notices (D-123, scripts/lib/third-party-notices.ts). The
//    admin's build writes its notices; the public build writes none and fails
//    if visitors' browsers would get outside code. Either guard disappears
//    silently if the integration is dropped from a config, so check both.
for (const [app, mode] of [
  ['public', 'none-in-browser'],
  ['admin', 'notices'],
] as const) {
  const config = readFileSync(path.join(root, `apps/${app}/astro.config.mjs`), 'utf8');
  if (!new RegExp(`thirdPartyNotices\\(\\{[^}]*mode: '${mode}'`).test(config)) {
    failures.push(`apps/${app}/astro.config.mjs: thirdPartyNotices({ mode: '${mode}' }) missing`);
  }
}
const adminNotices = path.join(root, 'apps/admin/dist/client/third-party-notices.txt');
if (!existsSync(adminNotices)) {
  failures.push('apps/admin: no third-party-notices.txt in the build (D-123)');
} else {
  const text = readFileSync(adminNotices, 'utf8');
  for (const name of ['astro', 'mediabunny', 'Inter (font)']) {
    if (!text.includes(`\n- ${name} `)) {
      failures.push(`apps/admin: third-party-notices.txt doesn't list ${name}`);
    }
  }
}
if (existsSync(path.join(root, 'apps/public/dist/client/third-party-notices.txt'))) {
  failures.push('apps/public: a third-party-notices.txt is in the public build (D-123)');
}

// 6. NFR-01's JavaScript budget, checked on the build so it can't creep (M7
//    step 8). A page can't load more script than the build contains, so while
//    ALL of the public build's JavaScript fits in the per-page 30 KB, every
//    page does, the feed included. Simple and conservative; if the whole
//    build ever outgrows 30 KB, this must become a per-page count (each
//    page's scripts and what they import) before anything ships.
const PAGE_BUDGET = 30 * 1024;
let publicJs = 0;
for (const file of files(path.join(root, 'apps/public/dist/client'), ['.js', '.mjs'])) {
  publicJs += gzipSync(readFileSync(file), { level: 9 }).length;
}
const kb = (n: number) => `${(n / 1024).toFixed(1)} KB`;
if (publicJs === 0) {
  failures.push('apps/public: no JavaScript found in the build (was it built?)');
} else if (publicJs > PAGE_BUDGET) {
  failures.push(
    `apps/public: all public JavaScript is ${kb(publicJs)} gzip, over the 30 KB a page may load ` +
      `(NFR-01). Count per page (the feed island may use 60 KB) instead of in total.`,
  );
} else {
  console.log(`Public JavaScript, all pages together: ${kb(publicJs)} gzip (budget 30 KB a page).`);
}

if (failures.length > 0) {
  console.error(`Bundle check failed:\n  ${failures.join('\n  ')}`);
  process.exit(1);
}
console.log('Bundle check passed.');
