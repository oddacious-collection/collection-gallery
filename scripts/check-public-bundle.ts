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
 * 7. Workers AI (Suggest tags) only where intended: an `ai` binding named AI
 *    in the admin's staging and production configs and builds, none in any
 *    local config (Workers AI has no local version, so a local run would
 *    spend real money) or in any other Worker, and the tests' fake model
 *    never in a build.
 * 8. The public Worker's only storage is the public media bucket (D-192):
 *    one R2 binding, MEDIA_PUBLIC, on a `cg-media-public-` bucket, in every
 *    environment and in the build. Originals, captions and documents live
 *    in the private bucket, so the public site can't serve them whatever
 *    its code does; the leak crawls only spot-check those addresses.
 * 9. The IndexNow key file (D-220) in the public build holds exactly the key
 *    the admin sends, and the public bundle never calls IndexNow.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { INDEXNOW_KEY } from '../packages/core/src/indexnow-key.ts';
import { readJsonc } from './lib/jsonc.ts';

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
    [/api\.indexnow\.org/, 'the call to IndexNow in public bundle'],
    [/x-cg-request/i, 'admin CSRF handling in public bundle'],
    [/CG_DEV_ONLY_ACCESS_BYPASS/, 'dev-only code in public bundle'],
    // A Workers AI model ID: the AI call (Suggest tags) is admin-only. (Table
    // names can't be checked: the shared schema module defines them all.)
    [/@cf\/[a-z0-9-]+\//, 'a Workers AI model in public bundle'],
  ],
);

// 2. Admin Worker: the dev bypass must be compiled out.
forbid(
  'apps/admin/dist',
  ['.mjs', '.js'],
  [
    [/CG_DEV_ONLY_ACCESS_BYPASS/, 'dev-only Access bypass shipped'],
    [/CG_TEST_ONLY_FAKE_AI/, 'the tests’ fake AI model shipped'],
  ],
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

// 7. Workers AI: real binding in deployed admin configs only; no stub ever.
type AiConfig = { ai?: { binding?: unknown }; services?: Array<{ binding?: unknown }> };
type WithEnvs = AiConfig & { env?: Record<string, AiConfig> };
const hasAi = (c: AiConfig | undefined) =>
  c?.ai !== undefined || (c?.services ?? []).some((s) => s.binding === 'AI');
const realAi = (c: AiConfig | undefined) =>
  c?.ai?.binding === 'AI' && !(c.services ?? []).some((s) => s.binding === 'AI');
{
  const admin = readJsonc(path.join(root, 'apps/admin/wrangler.jsonc')) as WithEnvs;
  if (hasAi(admin))
    failures.push('apps/admin/wrangler.jsonc: an AI binding at the (local) top level');
  for (const name of ['staging', 'production']) {
    if (!realAi(admin.env?.[name])) {
      failures.push(
        `apps/admin/wrangler.jsonc: ${name} needs "ai": { "binding": "AI" } and nothing else named AI`,
      );
    }
  }
  if (hasAi(readJsonc(path.join(root, 'apps/admin/wrangler.dev.jsonc')) as AiConfig)) {
    failures.push('apps/admin/wrangler.dev.jsonc: an AI binding in the dev server config');
  }
  for (const app of ['public', 'mail', 'backup']) {
    const c = readJsonc(path.join(root, `apps/${app}/wrangler.jsonc`)) as WithEnvs;
    if ([c, ...Object.values(c.env ?? {})].some(hasAi)) {
      failures.push(`apps/${app}/wrangler.jsonc: an AI binding (Suggest tags is admin-only)`);
    }
  }
  const built = path.join(root, 'apps/admin/dist/server/wrangler.json');
  if (existsSync(built)) {
    const c = JSON.parse(readFileSync(built, 'utf8')) as AiConfig & {
      vars?: Record<string, unknown>;
    };
    const environment = c.vars?.['ENVIRONMENT'];
    if (environment === 'local' ? hasAi(c) : !realAi(c)) {
      failures.push(
        `apps/admin/dist/server/wrangler.json: wrong AI binding for a ${String(environment)} build`,
      );
    }
  }
}

// 8. The public Worker reaches the public bucket only.
{
  type R2Config = { r2_buckets?: Array<{ binding?: unknown; bucket_name?: unknown }> };
  const onlyPublic = (c: R2Config) =>
    c.r2_buckets?.length === 1 &&
    c.r2_buckets[0]?.binding === 'MEDIA_PUBLIC' &&
    typeof c.r2_buckets[0].bucket_name === 'string' &&
    c.r2_buckets[0].bucket_name.startsWith('cg-media-public-');
  const c = readJsonc(path.join(root, 'apps/public/wrangler.jsonc')) as R2Config & {
    env?: Record<string, R2Config>;
  };
  for (const [name, config] of [['local', c], ...Object.entries(c.env ?? {})] as const) {
    if (!onlyPublic(config)) {
      failures.push(
        `apps/public/wrangler.jsonc (${name}): R2 must be exactly MEDIA_PUBLIC on a cg-media-public- bucket`,
      );
    }
  }
  const built = path.join(root, 'apps/public/dist/server/wrangler.json');
  if (existsSync(built) && !onlyPublic(JSON.parse(readFileSync(built, 'utf8')) as R2Config)) {
    failures.push(
      'apps/public/dist/server/wrangler.json: R2 must be exactly MEDIA_PUBLIC on a cg-media-public- bucket',
    );
  }
}

// 9. IndexNow's key file.
{
  const file = path.join(root, 'apps/public/dist/client', `${INDEXNOW_KEY}.txt`);
  if (!existsSync(file) || readFileSync(file, 'utf8') !== INDEXNOW_KEY) {
    failures.push(
      'apps/public/public/<key>.txt: missing, or not exactly the key in packages/core/src/indexnow-key.ts',
    );
  }
}

if (failures.length > 0) {
  console.error(`Bundle check failed:\n  ${failures.join('\n  ')}`);
  process.exit(1);
}
console.log('Bundle check passed.');
