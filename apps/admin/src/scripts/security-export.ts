/**
 * The Security page's Download CSV form. The form is a plain GET (the
 * download streams straight to disk), so it needs no CSRF header; this
 * script only checks it first and says exactly why next to the box when it
 * can't go (the "say why" rule: no silently disabled button, no browser
 * bubbles). The server checks the same rules (`parseExportQuery`); the
 * limits come from it through data attributes. Text is set with
 * textContent only (Trusted Types).
 *
 * Markup: <form data-security-export data-max-requests="31" data-max-findings="366" novalidate>
 *   with inputs kind (radios), from, to, and <p data-error-for="…"> per field.
 */
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;

function dayMs(value: string): number | null {
  if (!DAY.test(value)) return null;
  const ms = Date.parse(`${value}T00:00:00.000Z`);
  if (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== value) return null;
  return ms;
}

type Field = 'kind' | 'from' | 'to';

/** The same checks as the server's, in the same words. */
function problems(form: HTMLFormElement): Array<[Field, string]> {
  const out: Array<[Field, string]> = [];
  const data = new FormData(form);
  const kind = String(data.get('kind') ?? '');
  const max =
    kind === 'requests'
      ? Number(form.dataset['maxRequests'])
      : kind === 'findings'
        ? Number(form.dataset['maxFindings'])
        : null;
  if (max === null) out.push(['kind', 'Choose requests or findings.']);
  const from = String(data.get('from') ?? '').trim();
  const to = String(data.get('to') ?? '').trim();
  const fromMs = dayMs(from);
  const toMs = dayMs(to);
  const today = Date.parse(`${new Date().toISOString().slice(0, 10)}T00:00:00.000Z`);
  if (from === '') out.push(['from', 'Choose the first day.']);
  else if (fromMs === null) out.push(['from', 'Not a date: use the date picker (YYYY-MM-DD).']);
  if (to === '') out.push(['to', 'Choose the last day.']);
  else if (toMs === null) out.push(['to', 'Not a date: use the date picker (YYYY-MM-DD).']);
  else if (toMs > today) out.push(['to', 'The last day can’t be after today (UTC).']);
  if (fromMs !== null && toMs !== null && toMs <= today) {
    if (fromMs > toMs) {
      out.push(['from', 'The first day must be on or before the last day.']);
    } else if (max !== null) {
      const days = (toMs - fromMs) / DAY_MS + 1;
      if (days > max) {
        out.push([
          'from',
          `That’s ${days} days; one download of ${kind} covers at most ${max}. Choose a later first day, or download it in parts.`,
        ]);
      }
    }
  }
  return out;
}

for (const el of Array.from(document.querySelectorAll('form[data-security-export]'))) {
  const form = el as HTMLFormElement;
  const status = form.querySelector('[data-export-status]') as HTMLElement | null;
  const errorFor = (field: Field) =>
    form.querySelector(`[data-error-for="${field}"]`) as HTMLElement | null;
  const controls = (field: Field) =>
    Array.from(form.querySelectorAll(`[name="${field}"]`)) as HTMLInputElement[];

  const clear = () => {
    for (const field of ['kind', 'from', 'to'] as const) {
      const p = errorFor(field);
      if (p) p.textContent = '';
      for (const c of controls(field)) c.removeAttribute('aria-invalid');
    }
    if (status) status.textContent = '';
  };

  form.addEventListener('submit', (event) => {
    clear();
    const found = problems(form);
    if (found.length === 0) {
      // Let the browser make the GET: the file downloads, the page stays.
      if (status) {
        status.textContent =
          'Your download should start in a moment. It is recorded in the findings as “Security log downloaded”.';
      }
      return;
    }
    event.preventDefault();
    for (const [field, text] of found) {
      const p = errorFor(field);
      if (p && p.textContent === '') p.textContent = text;
      for (const c of controls(field)) c.setAttribute('aria-invalid', 'true');
    }
    const first = controls(found[0]?.[0] ?? 'from')[0];
    first?.scrollIntoView({ block: 'center' });
    first?.focus();
  });
  // Changing a box clears its own message (the rest stay until the next try).
  form.addEventListener('input', (event) => {
    const name = (event.target as HTMLInputElement | null)?.name;
    if (name !== 'kind' && name !== 'from' && name !== 'to') return;
    const p = errorFor(name);
    if (p) p.textContent = '';
    for (const c of controls(name)) c.removeAttribute('aria-invalid');
  });
}
