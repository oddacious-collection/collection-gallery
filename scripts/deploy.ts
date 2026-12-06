/**
 * Deploys one built Worker to staging or production, after checking that the
 * build and config are for exactly that Worker, and injecting values that are
 * deliberately NOT committed to this public repository because they can
 * identify the owner's Cloudflare account (D-37).
 *
 * Usage (after `CLOUDFLARE_ENV=<environment> npm run build`):
 *   node scripts/deploy.ts <staging|production> <public|admin|backup|mail> [--dry-run]
 *
 * Required env (secrets of the GitHub environment of the same name in CI, so
 * they're masked in the public logs):
 *   staging:    STAGING_PUBLIC_URL, STAGING_ADMIN_URL (the workers.dev
 *               hostnames); admin also ACCESS_TEAM_DOMAIN, ACCESS_AUD_ADMIN
 *   production: admin only: ACCESS_TEAM_DOMAIN, ACCESS_AUD_ADMIN (the
 *               `cg-admin` Access application). Production's origins are on
 *               the public domain and are committed in the configs.
 */
import { spawnSync, type SpawnSyncOptions } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { AccessAud, AccessTeamDomain } from '../packages/core/src/admin/config.ts';
import { staticHeadersFile } from '../packages/core/src/headers.ts';
import { readJsonc } from './lib/jsonc.ts';

const USAGE = 'usage: deploy.ts <staging|production> <public|admin|backup|mail> [--dry-run]';
const environment = process.argv[2];
const app = process.argv[3];
if (environment !== 'staging' && environment !== 'production') {
  console.error(USAGE);
  process.exit(2);
}
if (app !== 'public' && app !== 'admin' && app !== 'backup' && app !== 'mail') {
  console.error(USAGE);
  process.exit(2);
}
// The backup and mail Workers aren't Astro builds: they deploy from their own
// config's environment.
const isAstro = app !== 'backup' && app !== 'mail';
const dryRun = process.argv.includes('--dry-run');
const tag = `deploy ${environment} ${app}`;

function env(name: string): string {
  const v = process.env[name]?.trim();
  if (!v) {
    console.error(`${tag}: missing env ${name}`);
    process.exit(2);
  }
  return v.replace(/\/$/, '');
}

function fail(message: string): never {
  console.error(`${tag}: ${message}`);
  process.exit(1);
}

const cwd = path.join(import.meta.dirname, '..', 'apps', app);
const expectedName = `cg-${app}-${environment}`;

interface WorkerConfig {
  name?: unknown;
  workers_dev?: unknown;
  preview_urls?: unknown;
  routes?: unknown;
  route?: unknown;
  vars?: Record<string, unknown>;
  d1_databases?: Array<{ database_id?: unknown }>;
  env?: Record<string, WorkerConfig>;
}

// Guard: only deploy a build made for this environment, to the Worker that
// Access (or, for routeless Workers, nothing at all) exposes.
// (2026-11-22: a stray CLOUDFLARE_ENV made wrangler append a second
// "-staging" and create new, unprotected Workers. Never again.)
const config: WorkerConfig = isAstro
  ? (JSON.parse(readFileSync(path.join(cwd, 'dist/server/wrangler.json'), 'utf8')) as WorkerConfig)
  : ((readJsonc(path.join(cwd, 'wrangler.jsonc')) as WorkerConfig).env?.[environment] ?? {});

if (config.name !== expectedName) {
  fail(
    isAstro
      ? `built config is for "${String(config.name)}", expected "${expectedName}" (build with CLOUDFLARE_ENV=${environment})`
      : `the ${environment} config must name ${expectedName}`,
  );
}
if (config.preview_urls !== false) fail('preview_urls must be false (D-30)');
if (config.vars?.['ENVIRONMENT'] !== environment) {
  fail(`ENVIRONMENT is "${String(config.vars?.['ENVIRONMENT'])}", expected "${environment}"`);
}
// Staging's public and admin Workers live on workers.dev behind Worker-level
// Access (D-21, D-22); everything else, and all of production, has no
// workers.dev address (D-30).
const workersDevAllowed = environment === 'staging' && isAstro;
if (!workersDevAllowed && config.workers_dev !== false) {
  fail('workers_dev must be false');
}
if (environment === 'production') {
  // Custom domains are attached by hand, after their Access application
  // exists (D-22); the deploy token has no zone permissions, so a route in
  // the config could only fail or, worse, move a hostname.
  if (config.routes !== undefined || config.route !== undefined) {
    fail('production configs carry no routes (custom domains are attached by hand, D-22)');
  }
  // The committed placeholders (00000000-…) must have been replaced by the
  // real database IDs: a deploy never creates or guesses a database.
  for (const db of config.d1_databases ?? []) {
    if (typeof db.database_id !== 'string' || db.database_id.startsWith('00000000-')) {
      fail('a production database ID is still the placeholder (step 3 runbook, part A)');
    }
  }
}

// The public Worker serves static files without running, using the generated
// `_headers`: it must be this environment's policy, not a local one (no
// upgrade-insecure-requests) or another environment's (staging's noindex).
if (app === 'public') {
  const headersFile = readFileSync(path.join(cwd, 'dist/client/_headers'), 'utf8');
  if (headersFile !== staticHeadersFile({ host: 'public', environment })) {
    fail(`dist/client/_headers is not the ${environment} header policy`);
  }
}

// Deploy only output that passed the bundle guard (no admin code in public,
// no dev bypass in admin, no inline scripts or styles).
const bundle = spawnSync(
  process.execPath,
  [path.join(import.meta.dirname, 'check-public-bundle.ts')],
  { stdio: 'inherit' },
);
if (bundle.status !== 0) fail('bundle check failed');

// The admin refuses to start with a malformed value (fail closed, but the
// whole admin is down): check the same rules here so the deploy fails
// instead (2026-12-06). The values are never printed (D-37).
const access = () => {
  const teamDomain = env('ACCESS_TEAM_DOMAIN');
  const aud = env('ACCESS_AUD_ADMIN');
  if (!AccessTeamDomain.safeParse(teamDomain).success) {
    fail('ACCESS_TEAM_DOMAIN must be exactly https://<team>.cloudflareaccess.com');
  }
  if (!AccessAud.safeParse(aud).success) {
    fail('ACCESS_AUD_ADMIN must be the 64 lowercase hex characters of the AUD tag');
  }
  return { ACCESS_TEAM_DOMAIN: teamDomain, ACCESS_AUD: aud };
};
const vars: Record<string, string> =
  environment === 'production'
    ? app === 'admin'
      ? access()
      : {}
    : app === 'public'
      ? { PUBLIC_ORIGIN: env('STAGING_PUBLIC_URL') }
      : app === 'admin'
        ? {
            PUBLIC_ORIGIN: env('STAGING_PUBLIC_URL'),
            ADMIN_ORIGIN: env('STAGING_ADMIN_URL'),
            ...access(),
          }
        : app === 'mail'
          ? // The link in the owner's notification.
            { ADMIN_ORIGIN: env('STAGING_ADMIN_URL') }
          : {};

// The built config is already the flattened environment config.
// CLOUDFLARE_ENV must not reach wrangler here, or it applies the environment
// a second time.
const childEnv = { ...process.env };
delete childEnv['CLOUDFLARE_ENV'];
const opts: SpawnSyncOptions = { cwd, env: childEnv, shell: process.platform === 'win32' };

// A unique marker on this deployment, checked afterwards on the expected Worker.
const marker = `ci-${process.env['GITHUB_SHA'] ?? randomUUID()}`;

const args = [
  'wrangler',
  'deploy',
  '--config',
  ...(isAstro ? ['dist/server/wrangler.json'] : ['wrangler.jsonc', '--env', environment]),
  '--name',
  expectedName,
  '--message',
  marker,
  ...Object.entries(vars).flatMap(([k, v]) => ['--var', `${k}:${v}`]),
  ...(dryRun ? ['--dry-run'] : []),
];
const deployed = spawnSync('npx', args, { ...opts, stdio: 'inherit' });
if (deployed.status !== 0) process.exit(deployed.status ?? 1);
if (dryRun) process.exit(0);

// Verify the deploy landed on the expected Worker. Parse only: the JSON
// includes the deployer's identity, which must not reach the public CI log.
const status = spawnSync(
  'npx',
  ['wrangler', 'deployments', 'status', '--name', expectedName, '--json'],
  { ...opts, stdio: ['ignore', 'pipe', 'ignore'], encoding: 'utf8' },
);
let message: unknown;
try {
  const parsed = JSON.parse(String(status.stdout)) as { annotations?: Record<string, unknown> };
  message = parsed.annotations?.['workers/message'];
} catch {
  message = undefined;
}
if (message !== marker) fail(`${expectedName} is not running this deploy`);
console.log(`${tag}: verified ${expectedName} is running this deploy`);
