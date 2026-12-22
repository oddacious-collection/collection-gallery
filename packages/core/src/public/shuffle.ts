/**
 * Shuffle and "Surprise me" (PUB-09, PUB-10, D-83).
 *
 * A shuffle is a short random code in the address. The order it stands for
 * is derived from the code every time (a seeded Fisher–Yates over the
 * scope's items, sorted by id first so the input is always the same), so:
 * no repeats until the whole scope has been shown, even after a reload and
 * without JavaScript; nothing is stored anywhere; a shared link shows the
 * same order; the code identifies a shuffle, not a visitor (INV-3).
 *
 * After the last item a new cycle starts with a fresh order (the code and
 * the cycle number seed it), never repeating the last item straight away.
 */

/** A shuffle code: 8 lower-case letters and digits. */
export const SHUFFLE_CODE = /^[a-z0-9]{8}$/;
/** Sent by the button's own script (apps/public, scripts/surprise.ts), which asks where the surprise is before going there. */
export const SURPRISE_HEADER = 'x-cg-surprise';
const ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';

/** A new random code (Web Crypto; ~41 bits). */
export function newShuffleCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return Array.from(bytes, (b) => ALPHABET[b % ALPHABET.length]).join('');
}

/** FNV-1a, 32-bit: a stable seed from text. */
function hash(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

/** mulberry32: a small, good-enough seeded generator in [0, 1). */
function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffled<T>(items: readonly T[], seed: string): T[] {
  const out = [...items];
  const next = random(hash(seed));
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    const tmp = out[i] as T;
    out[i] = out[j] as T;
    out[j] = tmp;
  }
  return out;
}

/**
 * The order of `ids` for one cycle of a shuffle. Cycle 0 is the first pass;
 * a later cycle never starts with the previous cycle's last item.
 */
export function shuffleOrder(ids: readonly string[], code: string, cycle = 0): string[] {
  const sorted = [...ids].sort();
  // Cycle by cycle, comparing with the order the visitor actually saw last.
  let order: string[] = [];
  let lastShown: string | undefined;
  for (let c = 0; c <= cycle; c++) {
    order = shuffled(sorted, `${code}:${c}`);
    if (c > 0 && order.length > 1 && order[0] === lastShown) {
      const first = order[0] as string;
      order[0] = order[1] as string;
      order[1] = first;
    }
    lastShown = order[order.length - 1];
  }
  return order;
}

/** Surprises per shuffle: past this, start a new one. Keeps shuffleOrder cheap. */
export const MAX_SURPRISE = 100_000;

/** Which cycle and which place in it the nth surprise (1-based) is. */
export function shuffleSpot(n: number, count: number): { cycle: number; index: number } {
  const k = Math.min(Math.max(Math.trunc(n), 1), MAX_SURPRISE) - 1;
  return { cycle: Math.floor(k / Math.max(count, 1)), index: k % Math.max(count, 1) };
}
