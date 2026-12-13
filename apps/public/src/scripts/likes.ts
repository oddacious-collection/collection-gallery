/**
 * The like button (ANL-03; M6 step 4). Needs JavaScript (without it the
 * button stays hidden, which also keeps most bots out). The state comes from
 * the server ("liked today?"), so nothing is stored in the browser.
 *
 * Since Train 8 the server is asked only when the visitor reaches for the
 * button: the first time a mouse moves onto it or the keyboard focuses it
 * (a quick "liked today?" check), or when it is pressed (the like itself,
 * whose answer is the new state). Until then it shows as not liked, even
 * for an item liked earlier today: a page full of items no longer sends one
 * check per item (accepted trade-off, owner 2026-12-13). Touch screens have
 * no hover, so a tap is the first question and needs no separate check.
 */

interface LikeState {
  liked: boolean;
  count?: number;
}

function render(button: HTMLButtonElement, state: LikeState): void {
  // A toggle button keeps its name ("Like"); pressed says it's liked today.
  button.setAttribute('aria-pressed', String(state.liked));
  const counter = button.querySelector<HTMLElement>('[data-like-count]');
  if (counter) {
    counter.hidden = state.count === undefined;
    // The leading space keeps the button's name "Like 3", not "Like3".
    counter.textContent = state.count === undefined ? '' : ` ${state.count}`;
  }
}

function say(button: HTMLButtonElement, text: string): void {
  const status = button.parentElement?.querySelector<HTMLElement>('[data-like-status]');
  if (status) status.textContent = text;
}

/** The server's answer as a state, or null if it isn't one. */
async function stateFrom(res: Response): Promise<LikeState | null> {
  if (res.status === 204) return { liked: true };
  if (!(res.headers.get('content-type') ?? '').includes('application/json')) return null;
  try {
    const data = (await res.json()) as Partial<LikeState>;
    if (typeof data.liked !== 'boolean') return null;
    return typeof data.count === 'number'
      ? { liked: data.liked, count: data.count }
      : { liked: data.liked };
  } catch {
    return null;
  }
}

/** Shows and wires every like button under `root` that isn't wired yet. */
export function initLikes(root: Element | Document = document): void {
  root
    .querySelectorAll<HTMLButtonElement>('button[data-like]:not([data-like-ready])')
    .forEach((button) => {
      const slug = button.dataset['like'] ?? '';
      if (!slug) return;
      button.dataset['likeReady'] = '1';
      button.hidden = false;
      let state: LikeState = { liked: false };
      // Once the visitor has pressed it, a slower check must not undo the answer.
      let pressed = false;
      let asked = false;

      const check = async (): Promise<void> => {
        if (asked || pressed) return;
        asked = true;
        try {
          const res = await fetch(`/like?s=${encodeURIComponent(slug)}`, {
            headers: { accept: 'application/json' },
          });
          const fresh = res.ok ? await stateFrom(res) : null;
          if (fresh && !pressed) {
            state = fresh;
            render(button, state);
          }
        } catch {
          // Stays as shown; a press still works.
        }
      };
      // A mouse on the button, or keyboard focus on it. Touch taps also fire
      // pointer and focus events just before the click; they're left to the
      // click, so a tap costs one request, not two.
      button.addEventListener('pointerenter', (e) => {
        if (e.pointerType === 'mouse') void check();
      });
      button.addEventListener('focus', () => {
        if (button.matches(':focus-visible')) void check();
      });

      // Busy is aria-disabled, not disabled: disabling the focused button
      // would drop keyboard focus to the top of the page (M7 keyboard pass).
      let busy = false;
      button.addEventListener('click', async () => {
        if (state.liked || busy) return;
        busy = true;
        pressed = true;
        button.setAttribute('aria-disabled', 'true');
        say(button, '');
        try {
          const res = await fetch('/like', {
            method: 'POST',
            headers: {
              'content-type': 'application/x-www-form-urlencoded',
              accept: 'application/json',
            },
            body: new URLSearchParams({ s: slug }),
          });
          if (res.status === 429) say(button, 'Please try again later.');
          else if (res.ok) {
            state = (await stateFrom(res)) ?? { ...state, liked: true };
            render(button, state);
          } else say(button, "That didn't work. Please try again later.");
        } catch {
          say(button, "That didn't work. Please try again later.");
        } finally {
          busy = false;
          button.removeAttribute('aria-disabled');
        }
      });
    });
}
