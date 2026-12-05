/**
 * Uploading collector documents in the item editor (ADM-13): each chosen
 * file is sent as it is (the server checks what it is from its bytes and
 * strips pictures of metadata), one at a time, then the page reloads to
 * show them. Messages are set with textContent only (Trusted Types).
 */

const CSRF_HEADER = 'x-cg-request';
const MAX_BYTES = 25 * 1024 * 1024;

const REASON: Record<string, string> = {
  document_type: "isn't a PDF, JPEG, PNG or WebP file",
  document_unreadable: "couldn't be read (the picture may be damaged or an unusual kind)",
  document_too_large: 'is over 25 MB',
  unknown_provenance_event: 'the event it belongs to was deleted; reload the page',
  in_trash: 'the item is in the trash',
};

async function send(itemId: string, file: File, event: string): Promise<string | null> {
  if (file.size > MAX_BYTES) return REASON['document_too_large'] ?? 'too large';
  const headers: Record<string, string> = {
    [CSRF_HEADER]: '1',
    'content-type': 'application/octet-stream',
    'x-cg-filename': encodeURIComponent(file.name),
  };
  if (event) headers['x-cg-event'] = event;
  const res = await fetch(`/api/items/${encodeURIComponent(itemId)}/documents`, {
    method: 'POST',
    credentials: 'same-origin',
    headers,
    body: file,
  });
  if (res.ok) return null;
  if (res.status === 403) return 'your session has expired; reload the page to sign in again';
  const data = (await res.json().catch(() => ({}))) as {
    reason?: unknown;
    reasons?: unknown;
  };
  const reasons = [
    ...(typeof data.reason === 'string' ? [data.reason] : []),
    ...(Array.isArray(data.reasons) ? (data.reasons as string[]) : []),
  ];
  return reasons.map((r) => REASON[r] ?? r).join('; ') || 'something went wrong';
}

for (const box of document.querySelectorAll<HTMLElement>('[data-doc-upload]')) {
  const itemId = box.dataset['docUpload'] ?? '';
  const input = box.querySelector<HTMLInputElement>('[data-doc-files]');
  const eventSelect = box.querySelector('[data-doc-event]') as HTMLSelectElement | null;
  const button = box.querySelector<HTMLButtonElement>('[data-doc-send]');
  const message = box.querySelector<HTMLElement>('[data-doc-message]');
  if (!input || !button || !message) continue;
  const say = (text: string, ok: boolean) => {
    message.textContent = text;
    message.classList.toggle('error', !ok);
  };
  button.addEventListener('click', () => {
    const files = Array.from(input.files ?? []);
    if (files.length === 0) {
      say('Choose one or more files first.', false);
      return;
    }
    void (async () => {
      button.disabled = true;
      button.setAttribute('aria-busy', 'true');
      const failed: string[] = [];
      let done = 0;
      for (const file of files) {
        say(`Uploading ${done + 1} of ${files.length}: ${file.name}…`, true);
        try {
          const problem = await send(itemId, file, eventSelect?.value ?? '');
          if (problem) failed.push(`"${file.name}" ${problem}`);
        } catch {
          failed.push(`"${file.name}": network error, try again`);
        }
        done++;
      }
      button.disabled = false;
      button.removeAttribute('aria-busy');
      if (failed.length === 0) {
        window.location.reload();
        return;
      }
      const added = files.length - failed.length;
      say(
        `${added > 0 ? `${added} added. ` : ''}Not added: ${failed.join('; ')}.${added > 0 ? ' Reload the page to see the ones that were.' : ''}`,
        false,
      );
    })();
  });
}
