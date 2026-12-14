/**
 * A read shared by everything that renders one request, and never by two
 * requests (NFR-01): a page, its layout and its components ask for the same
 * value with that request's `Astro.locals` and get one answer from one
 * database read, started by whichever asks first. The answers are kept in a
 * WeakMap keyed on the locals object, which Astro makes afresh for every
 * request, so this never shares an answer between requests. (Keeping
 * site-wide values across requests is core's site-memory.ts, under the
 * change counter, Train 8.) Asked without locals, it asks afresh every time.
 * The read is given the locals, for the request's read session (lib/db.ts).
 */
export function oncePerRequest<T>(
  read: (locals?: object) => Promise<T>,
): (locals?: object) => Promise<T> {
  const answers = new WeakMap<object, Promise<T>>();
  return (locals) => {
    if (!locals) return read();
    let answer = answers.get(locals);
    if (!answer) {
      answer = read(locals);
      answers.set(locals, answer);
    }
    return answer;
  };
}
