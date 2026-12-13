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
 * Those real private files are sampled (D-192, tests/leak/sample.ts): every
 * kind present, then a random fill; `--full` checks all, `--seed N` repeats
 * a run's sample. Every planted (sentinel) check runs every time.
 *
 * Needs: STAGING_PUBLIC_URL, CF_ACCESS_CLIENT_ID, CF_ACCESS_CLIENT_SECRET
 * (public-site service token, D-24), CLOUDFLARE_API_TOKEN and
 * CLOUDFLARE_ACCOUNT_ID (D1 access for the SQL steps).
 */
import { STAGING_RATES } from '../tests/leak/crawl.ts';
import { applySql, privateFacts, runPhase, selfCheck } from '../tests/leak/run.ts';
import {
  SAMPLE_PLAN,
  sampleArgs,
  sampleLine,
  sampleMust404,
  seededRandom,
  type Must404,
} from '../tests/leak/sample.ts';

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

let sampling: ReturnType<typeof sampleArgs>;
try {
  sampling = sampleArgs(process.argv);
} catch (err) {
  console.error(err instanceof Error ? err.message : 'bad arguments');
  process.exit(2);
}
const sample = (must404: Must404[]): Must404[] => {
  if (sampling.full) return must404;
  const { chosen, report } = sampleMust404(must404, SAMPLE_PLAN, seededRandom(sampling.seed));
  console.log(`  Real private files: ${sampleLine(report)} (sample seed ${sampling.seed}).`);
  return chosen;
};

let failures = 0;
try {
  applySql(staging, 'sentinels.sql');
  applySql(staging, 'toggle-a.sql');
  // Train 8: under Cloudflare's rate-limiting rule (12 requests a second in all).
  if (!(await selfCheck(base, headers, undefined, STAGING_RATES))) failures++;
  const factsA = privateFacts(staging);
  failures += (
    await runPhase('a', base, factsA, headers, new Set(), undefined, sample, STAGING_RATES)
  ).failures.length;
  applySql(staging, 'toggle-b.sql');
  const checkedA = new Set(factsA.must404.map((m) => m.path));
  failures += (
    await runPhase(
      'b',
      base,
      privateFacts(staging),
      headers,
      checkedA,
      undefined,
      sample,
      STAGING_RATES,
    )
  ).failures.length;
} finally {
  applySql(staging, 'toggle-rest.sql'); // both private between runs
}
if (failures > 0) {
  console.error(`\nPrivacy-leak suite on staging FAILED: ${failures} problem(s).`);
  process.exit(1);
}
console.log('\nPrivacy-leak suite on staging passed (both phases).');
