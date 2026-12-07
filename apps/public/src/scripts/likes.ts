/**
 * The like button (ANL-03; M6 step 4). Needs JavaScript (without it the
 * button stays hidden, which also keeps most bots out). The state comes from
 * the server each time ("liked today?"), so nothing is stored in the browser.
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

async function check(button: HTMLButtonElement, slug: string): Promise<LikeState | null> {
  try {
    const res = await fetch(`/like?s=${encodeURIComponent(slug)}`, {
      headers: { accept: 'application/json' },
    });
    if (!res.ok) return null;
    const data = (await res.json()) as LikeState;
    render(button, data);
    return data;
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
      void check(button, slug).then((s) => {
        if (s) state = s;
      });
      // Busy is aria-disabled, not disabled: disabling the focused button
      // would drop keyboard focus to the top of the page (M7 keyboard pass).
      let busy = false;
      button.addEventListener('click', async () => {
        if (state.liked || busy) return;
        busy = true;
        button.setAttribute('aria-disabled', 'true');
        say(button, '');
        try {
          const res = await fetch('/like', {
            method: 'POST',
            headers: { 'content-type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ s: slug }),
          });
          if (res.status === 429) say(button, 'Please try again later.');
          else if (res.ok) {
            state = { ...state, liked: true };
            render(button, state);
            const fresh = await check(button, slug);
            if (fresh) state = fresh;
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
