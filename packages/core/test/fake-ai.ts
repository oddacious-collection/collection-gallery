/**
 * A fake Workers AI binding for tests (CG_TEST_ONLY_FAKE_AI): it records what
 * it was given and answers what the test says. `npm run check:bundle` fails if
 * that marker ever appears in a build, so it can't ship.
 */
import type { AiRunner, MinuteLimiter } from '../src/admin/suggest.ts';

export const FAKE_AI_MARKER = 'CG_TEST_ONLY_FAKE_AI';

export interface FakeAi extends AiRunner {
  calls: Array<{ model: string; inputs: Record<string, unknown> }>;
}

/** Answers with `reply` (a value, or a function of the inputs). */
export function fakeAi(
  reply: unknown | ((inputs: Record<string, unknown>) => unknown | Promise<unknown>),
): FakeAi {
  const calls: FakeAi['calls'] = [];
  return {
    calls,
    async run(model, inputs) {
      calls.push({ model, inputs });
      return typeof reply === 'function'
        ? await (reply as (i: Record<string, unknown>) => unknown)(inputs)
        : reply;
    },
  };
}

/** A JSON-mode answer, the way Workers AI returns it. */
export const answer = (tags: string[], categories: string[] = []) => ({
  response: { tags, categories },
});

/** A minute limiter that allows `allowed` calls, then refuses. */
export function fakeLimiter(allowed = Infinity): MinuteLimiter & { used: number } {
  return {
    used: 0,
    async limit() {
      this.used++;
      return { success: this.used <= allowed };
    },
  };
}
