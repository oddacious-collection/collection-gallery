/**
 * A read shared by everything that renders one request, and never by two
 * requests (NFR-01): a page, its layout and its components ask for the same
 * value with that request's `Astro.locals` and get one answer from one
 * database read, started by whichever asks first. The answers are kept in a
 * WeakMap keyed on the locals object, which Astro makes afresh for every
 * request, so nothing is kept between requests (no module-level cache: a
 * settings change shows on the very next request, well within D-45's 60 s).
 * Asked without locals, it reads afresh every time.
 */
export function oncePerRequest<T>(read: () => Promise<T>): (locals?: object) => Promise<T> {
  const answers = new WeakMap<object, Promise<T>>();
  return (locals) => {
    if (!locals) return read();
    let answer = answers.get(locals);
    if (!answer) {
      answer = read();
      answers.set(locals, answer);
    }
    return answer;
  };
}
