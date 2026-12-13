/**
 * Sampling the must-404 checks of real data (D-192). Staging and production
 * check their real hidden addresses and private files as well as the
 * planted ones; on production that was 7,600 requests a run, 74 % of the
 * crawl, while each kind of address is decided by one or two database
 * queries whatever the item:
 *
 * - every hidden item's four addresses go through `getPublicItemDetail` or
 *   `getPublicItemBySlug`, whose SQL holds `publiclyVisible`;
 * - every /media/ file goes through one SQL query (`servePublicMedia`)
 *   that holds `publiclyVisible` and "photo not removed", before the cache;
 * - originals, captions and documents are in the private bucket, which the
 *   public Worker has no binding to (check:bundle checks that).
 *
 * What can change the answer is why a thing is hidden (draft, private,
 * wishlist, trashed, a removed photo), so each run checks every such
 * "group" present, then a random fill; units of several addresses (an
 * item's four) are kept or dropped together. Text is not sampled: every
 * private value, every key included, is still looked for on every page.
 * A different sample each run; `--full` checks everything; the seed is
 * printed and `--seed` repeats a run's sample exactly.
 */

/** A must-404 check, optionally part of a sampled pool. */
export interface Must404 {
  /** Safe to print. */
  label: string;
  path: string;
  /** Sampled with others of the same pool (no pool: always checked). */
  pool?: string;
  /** Checks with the same unit are kept or dropped together (default: the path). */
  unit?: string;
  /** Why the thing is hidden: each group present gets at least `perGroup` units. */
  group?: string;
  /** Always checked (an unusual address). */
  always?: boolean;
}

export type SamplePlan = Record<string, { units: number; perGroup: number }>;

/** What production and staging check per run, by pool (D-192). */
export const SAMPLE_PLAN: SamplePlan = {
  /** All four addresses of each chosen item. */
  'hidden item': { units: 40, perGroup: 3 },
  'old slug': { units: 40, perGroup: 3 },
  /** Hidden items' photos, removed photos and inbox photos, in the public bucket. */
  'public-bucket file': { units: 100, perGroup: 3 },
  /** Originals, captions and documents, in the private bucket: spot checks. */
  'private-bucket file': { units: 10, perGroup: 1 },
};

/** A small seeded generator (mulberry32): the same seed, the same sample. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface PoolReport {
  pool: string;
  /** Units chosen, of how many. */
  units: number;
  of: number;
  /** Distinct groups present (every one is checked). */
  groups: number;
}

/**
 * The checks to run: everything outside a pool, and per pool every unit
 * marked `always`, `perGroup` units of each group, then random units up to
 * the plan's number. A pool within its number is checked whole. Order is
 * kept.
 */
export function sampleMust404<T extends Must404>(
  entries: readonly T[],
  plan: SamplePlan,
  random: () => number,
): { chosen: T[]; report: PoolReport[] } {
  type Unit = { key: string; group: string; always: boolean };
  const pools = new Map<string, Map<string, Unit>>();
  for (const e of entries) {
    if (e.pool === undefined || plan[e.pool] === undefined) continue;
    const units = pools.get(e.pool) ?? new Map<string, Unit>();
    pools.set(e.pool, units);
    const key = e.unit ?? e.path;
    const unit = units.get(key) ?? { key, group: e.group ?? '', always: false };
    unit.always ||= e.always === true;
    units.set(key, unit);
  }
  const keep = new Set<string>();
  const report: PoolReport[] = [];
  const shuffled = <U>(list: U[]): U[] => {
    const out = [...list];
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [out[i], out[j]] = [out[j] as U, out[i] as U];
    }
    return out;
  };
  for (const [pool, units] of pools) {
    const { units: wanted, perGroup } = plan[pool] as SamplePlan[string];
    const all = [...units.values()];
    const groups = new Map<string, Unit[]>();
    for (const u of all) groups.set(u.group, [...(groups.get(u.group) ?? []), u]);
    const chosen = new Set<string>();
    if (all.length <= wanted) {
      for (const u of all) chosen.add(u.key);
    } else {
      for (const u of all) if (u.always) chosen.add(u.key);
      for (const members of groups.values()) {
        let taken = members.filter((u) => chosen.has(u.key)).length;
        for (const u of shuffled(members)) {
          if (taken >= perGroup) break;
          if (!chosen.has(u.key)) {
            chosen.add(u.key);
            taken++;
          }
        }
      }
      for (const u of shuffled(all)) {
        if (chosen.size >= wanted) break;
        chosen.add(u.key);
      }
    }
    for (const key of chosen) keep.add(`${pool}\u0000${key}`);
    report.push({ pool, units: chosen.size, of: all.length, groups: groups.size });
  }
  const chosen = entries.filter(
    (e) =>
      e.pool === undefined ||
      plan[e.pool] === undefined ||
      keep.has(`${e.pool}\u0000${e.unit ?? e.path}`),
  );
  return { chosen, report };
}

/** "hidden item 40 of 423 (5 kinds)", for the log: counts only. */
export function sampleLine(report: readonly PoolReport[]): string {
  return (
    report
      .map(
        (r) =>
          `${r.pool} ${r.units} of ${r.of}` +
          (r.groups > 1 ? ` (${r.groups} kinds, each checked)` : ''),
      )
      .join(', ') || 'nothing sampled'
  );
}

/** `--full`, `--seed N` from the command line; a fresh seed otherwise. */
export function sampleArgs(argv: readonly string[]): { full: boolean; seed: number } {
  const full = argv.includes('--full');
  const at = argv.indexOf('--seed');
  const given = at >= 0 ? Number(argv[at + 1]) : NaN;
  if (at >= 0 && !Number.isInteger(given)) throw new Error('--seed needs a whole number');
  const seed = Number.isInteger(given) ? given : Math.floor(Math.random() * 2 ** 31);
  return { full, seed };
}
