/**
 * The posting queue page (D-222): moving an item in the line, with the ↑/↓
 * buttons or by typing its new place, so it works by keyboard and on a phone.
 * The row moves at once and the focus stays on what was pressed; the places
 * and expected times stay where they are, since they belong to the place and
 * not to the item. Moves are sent one after another; if one is refused, the
 * list goes back to the last order the server confirmed and the page says why.
 * Text is set with textContent only (Trusted Types).
 */
import { block, sayNextTo } from './why.ts';

const list = document.querySelector<HTMLElement>('[data-queue-list]');
const status = document.querySelector<HTMLElement>('[data-queue-status]');

const rows = () => Array.from(list?.querySelectorAll<HTMLElement>('[data-queue-item]') ?? []);
const idOf = (row: HTMLElement) => row.dataset['queueItem'] ?? '';
const times = rows().map((r) => r.querySelector('[data-queue-when]')?.textContent?.trim() ?? '');
let confirmed = rows().map(idOf);

/** Numbers, times and blocked ends, after any change of order. */
function draw(): void {
  const all = rows();
  all.forEach((row, i) => {
    const number = row.querySelector('[data-queue-number]');
    const when = row.querySelector('[data-queue-when]');
    const place = row.querySelector<HTMLInputElement>('input[name="to"]');
    if (number) number.textContent = String(i + 1);
    if (when) when.textContent = times[i] ?? '';
    if (place) place.value = String(i + 1);
    block(
      row.querySelector<HTMLElement>('[data-queue-move="up"]'),
      i === 0 ? 'It is already first.' : null,
    );
    block(
      row.querySelector<HTMLElement>('[data-queue-move="down"]'),
      i === all.length - 1 ? 'It is already last.' : null,
    );
  });
}

function arrange(order: string[]): void {
  const byId = new Map(rows().map((r) => [idOf(r), r]));
  for (const id of order) {
    const row = byId.get(id);
    if (row) list?.appendChild(row);
  }
  draw();
}

async function save(itemId: string, to: number): Promise<{ order: string[] } | { why: string }> {
  try {
    const res = await fetch('/api/queue/move', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'x-cg-request': '1', 'content-type': 'application/json' },
      body: JSON.stringify({ itemId, to }),
    });
    if (res.ok) return (await res.json()) as { order: string[] };
    return {
      why:
        res.status === 403
          ? 'Not moved: your session has expired. Reload the page to sign in again.'
          : res.status === 409
            ? 'Not moved: the queue changed meanwhile. Reload the page to see it as it is now.'
            : 'Not moved: something went wrong. The order is as it was.',
    };
  } catch {
    return { why: 'Not moved: network error. The order is as it was; try again.' };
  }
}

let last: Promise<void> = Promise.resolve();
let pending = 0;

/** Moves the row to a place (from 1), and keeps the focus on what was pressed. */
function move(row: HTMLElement, to: number, pressed: HTMLElement): void {
  const all = rows();
  const from = all.indexOf(row);
  if (!list || to < 1 || to > all.length || to - 1 === from) return;
  const others = all.filter((r) => r !== row);
  list.insertBefore(row, others[to - 1] ?? null);
  draw();
  pressed.focus();
  if (status) {
    const when = times[to - 1];
    status.textContent = `${row.dataset['title'] ?? 'It'} is now number ${to} of ${all.length}${when ? `, expected ${when}` : ''}.`;
  }
  pending++;
  last = last.then(async () => {
    const result = await save(idOf(row), to);
    pending--;
    if ('why' in result) {
      arrange(confirmed);
      if (status) status.textContent = '';
      sayNextTo(pressed, result.why);
      return;
    }
    confirmed = result.order;
    // An item was posted, approved or taken out meanwhile: show the real list.
    if (pending === 0 && confirmed.join() !== rows().map(idOf).join()) window.location.reload();
  });
}

list?.addEventListener('click', (event) => {
  const button = (event.target as Element | null)?.closest<HTMLElement>('[data-queue-move]');
  const row = button?.closest<HTMLElement>('[data-queue-item]');
  if (!button || !row) return;
  const place = rows().indexOf(row) + 1;
  move(row, button.dataset['queueMove'] === 'up' ? place - 1 : place + 1, button);
});

list?.addEventListener('submit', (event) => {
  const form = event.target;
  if (!(form instanceof HTMLFormElement) || !form.hasAttribute('data-queue-to')) return;
  event.preventDefault();
  const row = form.closest<HTMLElement>('[data-queue-item]');
  const input = form.querySelector<HTMLInputElement>('input[name="to"]');
  if (row && input) move(row, input.valueAsNumber, input);
});

draw();

// Before the first save, offer the timezone this browser is in.
const zone = document.querySelector('[data-queue-zone="guess"]') as HTMLSelectElement | null;
if (zone) {
  const here = Intl.DateTimeFormat().resolvedOptions().timeZone;
  if (Array.from(zone.options).some((o) => o.value === here)) zone.value = here;
}
