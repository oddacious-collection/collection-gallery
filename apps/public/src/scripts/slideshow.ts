/**
 * The slideshow (PUB-11; pages/slideshow.astro): one slide at a time, moving
 * on after the owner's interval; a video plays to its end first. Pause/Play,
 * Previous/Next (buttons, links, ←/→), Space to pause, full screen where the
 * browser supports it, sound for videos only when asked (in memory, PRV-01).
 * At the end of an item the next one is swapped in from the same page's
 * `?i=` + 1, fetched ahead; the address follows, so a reload resumes there.
 * No storage, no cookies; only our own requests (PRV-02).
 */
import { countView } from './beacon.ts';
interface ItemSlides {
  url: string;
  slides: HTMLElement[];
  next: string;
  prev: string;
}

const root = document.querySelector<HTMLElement>('[data-slideshow]');
const stage = root?.querySelector<HTMLElement>('[data-slides]');

if (root && stage) {
  const box: HTMLElement = stage;
  const seconds = Math.min(Math.max(Number(root.dataset['seconds']) || 6, 3), 15);
  const playButton = root.querySelector<HTMLButtonElement>('[data-show-play]');
  const soundButton = root.querySelector<HTMLButtonElement>('[data-show-sound]');
  const fullButton = root.querySelector<HTMLButtonElement>('[data-show-full]');
  const prevLink = root.querySelector<HTMLAnchorElement>('[data-show-prev]');
  const nextLink = root.querySelector<HTMLAnchorElement>('[data-show-next]');

  let nextUrl = root.dataset['next'] ?? '';
  let prevUrl = root.dataset['prev'] ?? '';
  let current = 0;
  let playing = true;
  let sound = false;
  let timer = 0;
  let viewTimer = 0;
  let busy = false;
  let ahead: Promise<ItemSlides | null> | null = null;

  const slides = () => Array.from(box.querySelectorAll<HTMLElement>('[data-slide]'));
  const videoOf = (s: HTMLElement | undefined) => s?.querySelector('video') ?? null;

  async function fetchItem(url: string): Promise<ItemSlides | null> {
    try {
      const res = await fetch(url, { headers: { accept: 'text/html' } });
      if (!res.ok) return null;
      const doc = new DOMParser().parseFromString(await res.text(), 'text/html');
      const show = doc.querySelector<HTMLElement>('[data-slideshow]');
      const list = doc.querySelectorAll<HTMLElement>('[data-slides] [data-slide]');
      if (!show || list.length === 0) return null;
      return {
        url,
        slides: Array.from(list).map((s) => document.importNode(s, true) as HTMLElement),
        next: show.dataset['next'] ?? '',
        prev: show.dataset['prev'] ?? '',
      };
    } catch {
      return null;
    }
  }

  function stopCurrent(): void {
    window.clearTimeout(timer);
    const v = videoOf(slides()[current]);
    if (v) v.pause();
  }

  function show(n: number): void {
    stopCurrent();
    const all = slides();
    current = Math.min(Math.max(n, 0), all.length - 1);
    all.forEach((s, k) => s.classList.toggle('active', k === current));
    const slide = all[current];
    // A view once the item has been on screen for a second (ANL-01).
    window.clearTimeout(viewTimer);
    viewTimer = window.setTimeout(() => countView(slide?.dataset['slug']), 1_000);
    const v = videoOf(slide);
    if (v) {
      v.muted = !sound;
      v.currentTime = 0;
      v.onended = () => {
        if (playing) void forward();
      };
      if (playing) void v.play().catch(() => undefined);
    } else if (playing) {
      timer = window.setTimeout(() => void forward(), seconds * 1000);
    }
  }

  async function goItem(direction: 'next' | 'prev'): Promise<void> {
    if (busy) return;
    busy = true;
    try {
      const target = direction === 'next' ? nextUrl : prevUrl;
      const data =
        (direction === 'next' && ahead ? await ahead : null) ?? (await fetchItem(target));
      if (!data) {
        window.location.assign(target);
        return;
      }
      stopCurrent();
      box.replaceChildren(...data.slides);
      nextUrl = data.next;
      prevUrl = data.prev;
      if (prevLink) prevLink.href = prevUrl;
      if (nextLink) nextLink.href = nextUrl;
      history.replaceState(null, '', data.url);
      ahead = fetchItem(nextUrl);
      show(direction === 'next' ? 0 : data.slides.length - 1);
    } finally {
      busy = false;
    }
  }

  async function forward(): Promise<void> {
    if (current < slides().length - 1) show(current + 1);
    else await goItem('next');
  }

  async function back(): Promise<void> {
    if (current > 0) show(current - 1);
    else await goItem('prev');
  }

  function setPlaying(on: boolean): void {
    playing = on;
    if (playButton) {
      // The name says what it does; no aria-pressed as well, or a screen
      // reader would announce "Play, not pressed" (M7 accessibility pass).
      playButton.textContent = on ? 'Pause' : 'Play';
    }
    if (on) show(current);
    else stopCurrent();
  }

  // Switch from the no-JavaScript layout (every photo stacked) to one slide at a time.
  root.classList.add('playing-mode');
  for (const b of [playButton, soundButton]) if (b) b.hidden = false;
  if (fullButton && document.fullscreenEnabled) fullButton.hidden = false;

  playButton?.addEventListener('click', () => setPlaying(!playing));
  soundButton?.addEventListener('click', () => {
    sound = !sound;
    soundButton.textContent = sound ? 'Sound on' : 'Sound off';
    const v = videoOf(slides()[current]);
    if (v) v.muted = !sound;
  });
  fullButton?.addEventListener('click', () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void root.requestFullscreen().catch(() => undefined);
  });
  nextLink?.addEventListener('click', (e) => {
    e.preventDefault();
    void forward();
  });
  prevLink?.addEventListener('click', (e) => {
    e.preventDefault();
    void back();
  });
  document.addEventListener('keydown', (e) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const t = e.target as HTMLElement | null;
    if (t && (t.tagName === 'BUTTON' || t.tagName === 'A') && e.key === ' ') return;
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      void forward();
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      void back();
    } else if (e.key === ' ') {
      e.preventDefault();
      setPlaying(!playing);
    }
  });

  ahead = fetchItem(nextUrl);
  show(0);
}
