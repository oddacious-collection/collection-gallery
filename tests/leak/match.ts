/**
 * Which of many markers occur in a text, in one pass over the text (D-138).
 *
 * The crawler looks for every private value (about 12,500 on production) in
 * every response (about 8,000). Asking `text.includes(marker)` once per
 * marker cost about 20 ms for a 10 KB page and 100 ms for 50 KB, all on the
 * one thread that also handles the requests in flight: minutes per run.
 * Here every marker of at least `K` characters is filed under a hash of its
 * first `K` characters; the text is walked once with a rolling hash, and only
 * markers filed under the hash at a position are compared there. Shorter
 * markers are few and still use `includes`.
 *
 * The answer is exactly the set `includes` would give: case-insensitive
 * markers are compared with the lowercased text (`toLowerCase()` on both,
 * as before), case-sensitive ones with the text as it is.
 */

/** Characters hashed per position. Production's text markers are 6 or more. */
const K = 6;

interface Index {
  /** Hash of a marker's first K characters → the markers filed under it. */
  byHash: Map<number, number[]>;
  /** Markers shorter than K, checked with `includes`. */
  short: number[];
}

function hashOf(s: string, from: number): number {
  let h = 0;
  for (let i = from; i < from + K; i++) h = (Math.imul(h, 31) + s.charCodeAt(i)) | 0;
  return h;
}

/** 31^(K-1), to drop the oldest character from the rolling hash. */
const DROP = (() => {
  let p = 1;
  for (let i = 1; i < K; i++) p = Math.imul(p, 31);
  return p;
})();

function build(values: string[], ids: number[]): Index {
  const byHash = new Map<number, number[]>();
  const short: number[] = [];
  for (const id of ids) {
    const v = values[id] as string;
    if (v.length < K) {
      short.push(id);
      continue;
    }
    const h = hashOf(v, 0);
    const list = byHash.get(h);
    if (list) list.push(id);
    else byHash.set(h, [id]);
  }
  return { byHash, short };
}

function search(text: string, index: Index, values: string[], hits: Set<number>): void {
  for (const id of index.short) {
    if (!hits.has(id) && text.includes(values[id] as string)) hits.add(id);
  }
  if (index.byHash.size === 0 || text.length < K) return;
  let h = hashOf(text, 0);
  const last = text.length - K;
  for (let i = 0; ; i++) {
    const list = index.byHash.get(h);
    if (list) {
      for (const id of list) {
        if (!hits.has(id) && text.startsWith(values[id] as string, i)) hits.add(id);
      }
    }
    if (i === last) break;
    h = (Math.imul(h - Math.imul(text.charCodeAt(i), DROP), 31) + text.charCodeAt(i + K)) | 0;
  }
}

export interface Marker {
  value: string;
  caseSensitive?: boolean;
}

/**
 * Builds the index once; `find(text)` returns the positions (in the order
 * given) of the markers the text contains.
 */
export function markerMatcher(markers: readonly Marker[]): (text: string) => number[] {
  const lowered = markers.map((m) => (m.caseSensitive ? m.value : m.value.toLowerCase()));
  const ci: number[] = [];
  const cs: number[] = [];
  markers.forEach((m, i) => (m.caseSensitive ? cs : ci).push(i));
  const ciIndex = build(lowered, ci);
  const csIndex = build(lowered, cs);
  return (text: string) => {
    const hits = new Set<number>();
    if (ci.length) search(text.toLowerCase(), ciIndex, lowered, hits);
    if (cs.length) search(text, csIndex, lowered, hits);
    return [...hits].sort((a, b) => a - b);
  };
}
