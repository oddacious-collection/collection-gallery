/**
 * Captions on the item editor (MED-12, D-65): pick a .txt, .vtt or .srt file for a
 * video and it is sent as-is; the server checks it and publishes a cleaned
 * WebVTT copy. Messages use textContent only (Trusted Types).
 */

import { MAX_BYTES, message } from './caption-text.ts';

const CSRF = { 'x-cg-request': '1' };

for (const box of document.querySelectorAll<HTMLElement>('[data-captions]')) {
  const input = box.querySelector<HTMLInputElement>('[data-captions-input]');
  const status = box.querySelector<HTMLElement>('[data-captions-message]');
  const mediaId = box.dataset['captions'] ?? '';
  if (!input || !status) continue;
  const show = (text: string, ok: boolean) => {
    status.textContent = text;
    status.classList.toggle('error', !ok);
  };
  input.addEventListener('change', () => {
    const file = input.files?.[0];
    if (!file) return;
    if (file.size > MAX_BYTES) {
      show(message(400, { reason: 'captions_too_large' }), false);
      input.value = '';
      return;
    }
    void (async () => {
      input.disabled = true;
      show('Checking and adding the captions…', true);
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const res = await fetch(`/api/media/${encodeURIComponent(mediaId)}/captions`, {
          method: 'PUT',
          credentials: 'same-origin',
          headers: { ...CSRF, 'content-type': 'application/octet-stream' },
          body: bytes,
        });
        const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
        if (!res.ok) {
          show(message(res.status, data), false);
          return;
        }
        const n = typeof data['cues'] === 'number' ? data['cues'] : 0;
        show(`Added ${n} caption${n === 1 ? '' : 's'}. Reloading…`, true);
        window.location.reload();
      } catch {
        show('Network error. Nothing was changed; try again.', false);
      } finally {
        input.disabled = false;
        input.value = '';
      }
    })();
  });
}
