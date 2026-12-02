/**
 * Privacy-leak suite against real staging, after each deploy (TST-02, D-24).
 *
 *   1. make sure the sentinel data is on staging (tests/leak/sentinels.sql,
 *      idempotent; it stays there between runs);
 *   2. self-check, then crawl the public staging site (phase A);
 *   3. flip the two toggle items (toggle-b.sql) and crawl again (phase B);
 *   4. always end with both toggle items private (toggle-rest.sql), so between
 *      runs the only public test item is "Leak test public item".
 *
 * Besides the sentinels it checks staging's real private storage keys and
 * internal IDs (read from D1); reports print labels only, never values.
 *
 * Needs: STAGING_PUBLIC_URL, CF_ACCESS_CLIENT_ID, CF_ACCESS_CLIENT_SECRET
 * (public-site service token, D-24), CLOUDFLARE_API_TOKEN and
 * CLOUDFLARE_ACCOUNT_ID (D1 access for the SQL steps).
 */
import { applySql, privateFacts, runPhase, selfCheck } from '../tests/leak/run.ts';

function env(name: string): string {
  const v = process.env[name];
  if (!v) {
    console.error(`Missing ${name}.`);
    process.exit(2);
  }
  return v;
}

const base = env('STAGING_PUBLIC_URL');
const headers = {
  'CF-Access-Client-Id': env('CF_ACCESS_CLIENT_ID'),
  'CF-Access-Client-Secret': env('CF_ACCESS_CLIENT_SECRET'),
};
// CI authenticates wrangler with an API token. A local run (D-76) may use
// the owner's own `wrangler login` instead.
if (process.env['CI']) env('CLOUDFLARE_API_TOKEN');
env('CLOUDFLARE_ACCOUNT_ID');
const staging = { kind: 'staging' } as const;

let failures = 0;
try {
  applySql(staging, 'sentinels.sql');
  applySql(staging, 'toggle-a.sql');
  if (!(await selfCheck(base, headers))) failures++;
  const factsA = privateFacts(staging);
  failures += (await runPhase('a', base, factsA, headers)).failures.length;
  applySql(staging, 'toggle-b.sql');
  const checkedA = new Set(factsA.must404.map((m) => m.path));
  failures += (await runPhase('b', base, privateFacts(staging), headers, checkedA)).failures.length;
} finally {
  applySql(staging, 'toggle-rest.sql'); // both private between runs
}
if (failures > 0) {
  console.error(`\nPrivacy-leak suite on staging FAILED: ${failures} problem(s).`);
  process.exit(1);
}
console.log('\nPrivacy-leak suite on staging passed (both phases).');
