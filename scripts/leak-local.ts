/**
 * Privacy-leak suite, local deploy gate (TST-02). Runs against the BUILT
 * public Worker and the local data (npm run build, db:migrate:local and
 * db:seed:local first):
 *
 *   1. add the sentinel data (tests/leak/sentinels.sql, and queue-local.sql:
 *      a draft waiting in the posting queue), phase A;
 *   2. start the public site and crawl it;
 *   3. flip two items private <-> public (toggle-b.sql), restart, crawl again;
 *   4. always: put the toggle back and remove the sentinel rows.
 *
 * Exits 1 on any leak. CI runs it before any deploy.
 */
import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { ROOT, applySql, privateFacts, runPhase, selfCheck } from '../tests/leak/run.ts';

const BASE = 'http://localhost:4321';
/** Files have their own host locally, as on production (M7 step 4; scripts/media-host.ts). */
const MEDIA_BASE = 'http://localhost:4323';
const local = { kind: 'local' } as const;

function startMediaHost(): ChildProcess {
  // Its own process group off Windows, as for the public server: stop()
  // kills the group (-pid), and without one the kill missed and the run
  // never exited on Linux CI.
  return spawn(process.execPath, ['scripts/media-host.ts'], {
    cwd: ROOT,
    stdio: 'ignore',
    detached: process.platform !== 'win32',
  });
}

function startPublic(): ChildProcess {
  return spawn('npm run preview -w @cg/public', {
    cwd: ROOT,
    shell: true,
    stdio: 'ignore',
    detached: process.platform !== 'win32',
  });
}

function stop(child: ChildProcess): void {
  if (child.pid === undefined) return;
  if (process.platform === 'win32') {
    try {
      execFileSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    } catch {
      // already gone
    }
  } else {
    try {
      process.kill(-child.pid, 'SIGTERM');
    } catch {
      // already gone
    }
  }
}

async function waitUntilUp(): Promise<void> {
  const until = Date.now() + 90_000;
  while (Date.now() < until) {
    try {
      const res = await fetch(`${BASE}/robots.txt`);
      if (res.ok) return;
    } catch {
      // not yet
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error('the public site did not start');
}

async function freePort(): Promise<void> {
  try {
    await fetch(`${BASE}/robots.txt`);
  } catch {
    return;
  }
  throw new Error(
    `something is already serving ${BASE}; stop it first (it would be a stale build)`,
  );
}

let failures = 0;
let server: ChildProcess | null = null;
let mediaHost: ChildProcess | null = null;
try {
  await freePort();
  mediaHost = startMediaHost();
  applySql(local, 'sentinels.sql');
  applySql(local, 'queue-local.sql');
  // Phase B only re-checks the private files that are new since phase A.
  const checked = new Set<string>();
  for (const phase of ['a', 'b'] as const) {
    applySql(local, `toggle-${phase}.sql`);
    // Read before starting the site: Wrangler's local D1 must not run beside it.
    const facts = privateFacts(local);
    server = startPublic();
    await waitUntilUp();
    if (phase === 'a' && !(await selfCheck(BASE, {}, MEDIA_BASE))) failures++;
    failures += (await runPhase(phase, BASE, facts, {}, checked, MEDIA_BASE)).failures.length;
    for (const m of facts.must404) checked.add(m.path);
    stop(server);
    server = null;
    await new Promise((r) => setTimeout(r, 1500));
  }
} finally {
  if (server) stop(server);
  if (mediaHost) stop(mediaHost);
  applySql(local, 'toggle-a.sql');
  applySql(local, 'cleanup-local.sql');
}
if (failures > 0) {
  console.error(`\nPrivacy-leak suite FAILED: ${failures} problem(s).`);
  process.exit(1);
}
console.log('\nPrivacy-leak suite passed (both phases).');
