/**
 * Editing a video's captions in place on the item editor (MED-12, D-65;
 * Train 5). "Edit captions here" opens the captions as plain text (the form
 * the help teaches) beside the video. Putting the cursor on a caption's time
 * line, by click or keyboard, moves the video to that time. "Save captions"
 * sends the text through the same checks and the same replace path as an
 * uploaded file (a new file key, MED-13).
 *
 * The video and the text load only when the panel is first opened. Text is
 * set with textContent and `value` only (Trusted Types); no inline script or
 * style (CSP).
 */
import { block, clearNote, sayNextTo } from '../why.ts';
import { MAX_BYTES, blockSpan, lineStart, message } from './caption-text.ts';

const CSRF = { 'x-cg-request': '1' };

const UNCHANGED = 'Nothing to save: the captions are as they were saved.';
const EMPTY = 'The box is empty. To take the captions off this video, use Remove captions instead.';
const LOADING = 'The captions are still loading.';

/** "1:02.5" for 62.5 seconds (a tenth of a second is enough to read). */
function clock(seconds: number): string {
  const tenths = Math.floor(seconds * 10);
  const s = Math.floor(tenths / 10);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}.${tenths % 10}`;
}

const unsaved = new Set<string>();
window.addEventListener('beforeunload', (event) => {
  if (unsaved.size > 0) event.preventDefault();
});

for (const panel of document.querySelectorAll<HTMLDetailsElement>('[data-captions-edit]')) {
  const mediaId = panel.dataset['captionsEdit'] ?? '';
  const video = panel.querySelector<HTMLVideoElement>('[data-captions-video]');
  const text = panel.querySelector<HTMLTextAreaElement>('[data-captions-text]');
  const save = panel.querySelector<HTMLButtonElement>('[data-captions-save]');
  const status = panel.querySelector<HTMLElement>('[data-captions-edit-message]');
  const now = panel.querySelector<HTMLElement>('[data-captions-now]');
  if (!mediaId || !video || !text || !save || !status) continue;
  const api = `/api/media/${encodeURIComponent(mediaId)}/captions`;
  // Whether the video had captions when the page was made (a first save reloads, to show the
  // Download and Remove buttons).
  const hadCaptions = panel.dataset['hasCaptions'] === '1';
  let saved: string | null = null; // the text as last loaded or saved
  let started = false;

  const show = (words: string, ok: boolean) => {
    status.textContent = words;
    status.classList.toggle('error', !ok);
  };

  const refresh = () => {
    const changed = saved !== null && text.value !== saved;
    if (changed) unsaved.add(mediaId);
    else unsaved.delete(mediaId);
    if (saved === null) block(save, LOADING);
    else if (!changed) block(save, UNCHANGED);
    else if (text.value.trim() === '') block(save, EMPTY);
    // Unblocks only a blocked Save: a refusal's note beside it stays until the next edit.
    else if (save.getAttribute('aria-disabled') === 'true') block(save, null);
  };

  const showTrack = (vttKey: string | null) => {
    for (const old of video.querySelectorAll('track')) old.remove();
    if (!vttKey) return;
    const track = document.createElement('track');
    track.kind = 'captions';
    track.label = 'English';
    track.srclang = 'en';
    track.src = `/media/${encodeURIComponent(vttKey)}`;
    track.default = true;
    video.appendChild(track);
  };

  const load = async () => {
    show('Loading the captions…', true);
    try {
      const res = await fetch(api, { credentials: 'same-origin' });
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (!res.ok) {
        show(
          res.status === 403
            ? message(403, data)
            : 'The captions couldn’t be loaded. Reload the page to try again.',
          false,
        );
        return;
      }
      saved = typeof data['text'] === 'string' ? data['text'] : '';
      text.value = saved;
      text.readOnly = false;
      showTrack(typeof data['vttKey'] === 'string' ? data['vttKey'] : null);
      show(
        saved === ''
          ? 'No captions yet: write them in the box, one time line, its words, then an empty line.'
          : '',
        true,
      );
    } catch {
      show('Network error: the captions couldn’t be loaded. Reload the page to try again.', false);
    } finally {
      refresh();
    }
  };

  panel.addEventListener('toggle', () => {
    if (!panel.open || started) return;
    started = true;
    video.src = `/media/video/${encodeURIComponent(mediaId)}`;
    void load();
  });

  // Putting the cursor on a time line moves the video there.
  let lastLine = -1;
  const follow = () => {
    const before = text.value.slice(0, text.selectionStart);
    const lineNo = before.split('\n').length - 1;
    if (lineNo === lastLine) return;
    lastLine = lineNo;
    const line = text.value.split('\n')[lineNo] ?? '';
    const at = lineStart(line.trim());
    if (at === null) return;
    const end = Number.isFinite(video.duration) ? video.duration : Infinity;
    video.currentTime = Math.min(at, end);
  };
  text.addEventListener('click', () => {
    lastLine = -1;
    follow();
  });
  text.addEventListener('keyup', (event) => {
    if (event.key.startsWith('Arrow') || event.key === 'Home' || event.key === 'End') follow();
  });
  text.addEventListener('input', () => {
    clearNote(save);
    refresh();
  });

  if (now) {
    video.addEventListener('timeupdate', () => {
      now.textContent = clock(video.currentTime);
    });
  }

  save.addEventListener('click', () => {
    const bytes = new TextEncoder().encode(text.value);
    if (bytes.length > MAX_BYTES) {
      sayNextTo(save, 'That’s too much text for captions (256 KB at most).');
      return;
    }
    void (async () => {
      save.disabled = true;
      show('Checking and saving the captions…', true);
      try {
        const res = await fetch(api, {
          method: 'PUT',
          credentials: 'same-origin',
          headers: { ...CSRF, 'content-type': 'text/plain; charset=utf-8' },
          body: bytes,
        });
        const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
        if (!res.ok) {
          show('', true);
          const words =
            data['reason'] === 'captions_empty'
              ? 'There are no captions in the box. Each caption needs a time line like 0:01 - 0:03, then its words.'
              : message(res.status, data, (n) => ` (caption ${n} in the box, now selected)`);
          sayNextTo(save, `${words} Nothing was saved.`);
          const span =
            typeof data['block'] === 'number' ? blockSpan(text.value, data['block']) : null;
          if (span) {
            text.focus();
            text.setSelectionRange(span.start, span.end);
          }
          return;
        }
        const n = typeof data['cues'] === 'number' ? data['cues'] : 0;
        saved = text.value;
        unsaved.delete(mediaId);
        if (!hadCaptions) {
          show(`Saved ${n} caption${n === 1 ? '' : 's'}. Reloading…`, true);
          window.location.reload();
          return;
        }
        showTrack(typeof data['vttKey'] === 'string' ? data['vttKey'] : null);
        show(`Saved ${n} caption${n === 1 ? '' : 's'}.`, true);
      } catch {
        show('Network error. Nothing was saved; try again.', false);
      } finally {
        save.disabled = false;
        refresh();
      }
    })();
  });

  refresh();
}
