/**
 * "Say why" (D-NEW-F-1): no admin control is ever silently blocked. Pressing
 * one that can't act yet shows, right next to it, what's wrong and what to
 * do; a form that can't be sent marks each field that needs fixing, with the
 * fix, and moves to the first one (owner, 2026-12-08: "if any page prevents
 * you from taking an action like saving/closing, it should also tell me
 * exactly why, so I know what to correct").
 *
 *   - A control that can't act yet is `aria-disabled="true"` with its reason
 *     in `data-why` (set with `block()`), never the `disabled` attribute: a
 *     disabled button ignores presses, so it can't say why. (A control may
 *     still be `disabled` while its own request runs and the page says so.)
 *   - Every admin form is `novalidate`: the browser's own bubbles don't show
 *     everywhere (iPhone Safari), so a press looked like nothing happened.
 *     The same checks (`required`, `pattern`, `maxlength`, dates, numbers)
 *     run here instead, with our own words under each field.
 *   - The server's refusals of single fields (its Zod issues) are shown
 *     under the same fields (`showFieldIssues`), by the field's `name`.
 *
 * Loaded on every admin page by api.ts. Text is set with textContent only
 * (Trusted Types), and nothing here is an inline script or style (CSP).
 */

type Field = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;

const isField = (el: unknown): el is Field =>
  el instanceof HTMLInputElement ||
  el instanceof HTMLSelectElement ||
  el instanceof HTMLTextAreaElement;

let serial = 0;
const newId = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${(serial += 1)}`;

/** Opens any folded panel around `el`, so what's shown in it can be seen. */
function unfold(el: Element | Field): void {
  for (let d = el.closest('details'); d; d = d.parentElement?.closest('details') ?? null) {
    d.open = true;
  }
}

/** Moves to a message: scrolls it into view and gives it the focus. */
export function reveal(el: HTMLElement | Field): void {
  unfold(el);
  if (!el.hasAttribute('tabindex') && !isField(el) && !(el instanceof HTMLButtonElement)) {
    el.tabIndex = -1;
  }
  el.focus({ preventScroll: true });
  el.scrollIntoView({ block: 'center', behavior: 'auto' });
}

// ------------------------------------------------------------------ blocked controls

/** Where a note about `el` goes: after its row of buttons, or its label. */
function anchorOf(el: HTMLElement): HTMLElement {
  return (
    el.closest<HTMLElement>('label') ??
    el.closest<HTMLElement>('.actions') ??
    el.closest<HTMLElement>('.row') ??
    el
  );
}

function noteOf(el: HTMLElement): HTMLElement | null {
  const id = el.dataset['whyNote'];
  return id ? document.getElementById(id) : null;
}

/**
 * Shows `text` right next to the control `el` (one note per control, reused),
 * and, for a refusal, moves to it (unless `move` is false: the focus is
 * already on what needs fixing).
 */
export function sayNextTo(el: HTMLElement, text: string, ok = false, move = !ok): HTMLElement {
  let note = noteOf(el);
  if (!note) {
    note = document.createElement('p');
    note.id = newId('why');
    note.className = 'message why';
    note.dataset['whyFor'] = '';
    el.dataset['whyNote'] = note.id;
    anchorOf(el).insertAdjacentElement('afterend', note);
  }
  note.setAttribute('role', ok ? 'status' : 'alert');
  note.textContent = text;
  note.classList.toggle('error', !ok);
  if (move) reveal(note);
  return note;
}

/** Removes the note `sayNextTo` left by `el`, if any. */
export function clearNote(el: HTMLElement): void {
  noteOf(el)?.remove();
  delete el.dataset['whyNote'];
}

/**
 * Blocks `el` with a reason (pressing it then says why), or, with `null`,
 * lets it act again. Either way it's never left `disabled`.
 */
export function block(el: HTMLElement | null | undefined, reason: string | null): void {
  if (!el) return;
  if ('disabled' in el) (el as HTMLButtonElement).disabled = false;
  if (reason) {
    el.setAttribute('aria-disabled', 'true');
    el.dataset['why'] = reason;
    // A note already showing keeps up with the new reason.
    const note = noteOf(el);
    if (note) note.textContent = reason;
  } else {
    el.removeAttribute('aria-disabled');
    delete el.dataset['why'];
    clearNote(el);
  }
}

// Runs before any page script's own click handler (capture, on window): a
// blocked control does nothing but say why. Keyboard presses (Enter, Space)
// and a form's implicit submission arrive here as clicks too.
window.addEventListener(
  'click',
  (event) => {
    const target = event.target instanceof Element ? event.target : null;
    const el = target?.closest<HTMLElement>('[aria-disabled="true"]');
    if (!el) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    sayNextTo(el, el.dataset['why'] ?? "This can't be used right now.");
  },
  true,
);

// ------------------------------------------------------------------ field messages

function labelText(field: Field): string {
  const text =
    (field.id &&
      document.querySelector(`label[for="${CSS.escape(field.id)}"]`)?.textContent?.trim()) ||
    field.closest('label')?.textContent?.trim() ||
    field.getAttribute('aria-label') ||
    field.name;
  return text.replace(/\s+/g, ' ').replace(/[:*]\s*$/, '');
}

/** The fix for a field that fails the browser's own checks, in plain words. */
export function problemOf(field: Field): string | null {
  const v = field.validity;
  if (v.valid) return null;
  const type = field instanceof HTMLInputElement ? field.type : field.tagName.toLowerCase();
  const input = field instanceof HTMLInputElement ? field : null;
  const isDate = type === 'date' || type === 'datetime-local' || type === 'month';
  if (v.badInput) return isDate ? 'Enter a whole date, or clear the box.' : 'Enter a number.';
  if (v.valueMissing) {
    if (type === 'checkbox') return 'Tick this box first.';
    if (type === 'radio') return 'Choose one of these.';
    if (type === 'select') return 'Choose one.';
    if (type === 'file') return 'Choose a file.';
    return 'Fill this in.';
  }
  if (v.typeMismatch) {
    if (type === 'email') return 'Enter an email address, like name@example.com.';
    if (type === 'url') return 'Enter a whole web address, starting with https://.';
  }
  if (v.patternMismatch) return field.title || "This isn't in the form this box needs.";
  if (v.tooLong && 'maxLength' in field) {
    return `Use at most ${field.maxLength} characters (now ${field.value.length}).`;
  }
  if (v.tooShort && 'minLength' in field) {
    return `Use at least ${field.minLength} characters (now ${field.value.length}).`;
  }
  if (v.rangeUnderflow && input) {
    return isDate ? `Use ${input.min} or later.` : `Use ${input.min} or more.`;
  }
  if (v.rangeOverflow && input) {
    return isDate ? `Use ${input.max} or earlier.` : `Use ${input.max} or less.`;
  }
  if (v.stepMismatch && input) {
    const step = input.step && input.step !== 'any' ? input.step : '1';
    return step === '1' ? 'Use a whole number.' : `Use a multiple of ${step}.`;
  }
  return field.validationMessage || "This value can't be used here.";
}

/** Takes the message off one field. */
function clearField(field: HTMLElement | Field): void {
  const note = field.id
    ? document.querySelector(`[data-field-error="${CSS.escape(field.id)}"]`)
    : null;
  field.removeAttribute('aria-invalid');
  if (!note) return;
  const rest = (field.getAttribute('aria-describedby') ?? '')
    .split(/\s+/)
    .filter((id) => id && id !== note.id)
    .join(' ');
  if (rest) field.setAttribute('aria-describedby', rest);
  else field.removeAttribute('aria-describedby');
  note.remove();
}

/** Clears every field message inside `scope`. */
export function clearFieldErrors(scope: Element): void {
  for (const note of Array.from(scope.querySelectorAll('[data-field-error]'))) {
    const field = document.getElementById(note.getAttribute('data-field-error') ?? '');
    if (field) clearField(field);
    else note.remove();
  }
}

/** Shows `text` under `field`, tied to it for screen readers. */
export function markField(field: Field, text: string): void {
  if (!field.id) field.id = newId('field');
  let note = document.querySelector<HTMLElement>(`[data-field-error="${CSS.escape(field.id)}"]`);
  if (!note) {
    note = document.createElement('p');
    note.id = newId('field-error');
    note.className = 'field-error';
    note.dataset['fieldError'] = field.id;
    const after =
      field.type === 'checkbox' || field.type === 'radio'
        ? (field.closest('label') ?? field)
        : field;
    after.insertAdjacentElement('afterend', note);
    const described = field.getAttribute('aria-describedby');
    field.setAttribute('aria-describedby', described ? `${described} ${note.id}` : note.id);
  }
  note.textContent = text;
  field.setAttribute('aria-invalid', 'true');
}

/** The form's own message box, if it has one. */
const formMessage = (form: HTMLFormElement) =>
  form.querySelector<HTMLElement>('[data-api-message]');

/** A field is checked unless it is switched off or inside a hidden part of the page. */
const checked = (field: Field) =>
  !field.disabled && field.willValidate && !field.closest('[hidden]');

/**
 * Runs the form's own checks. Marks each field that fails, says so in the
 * form's message, moves to the first, and returns false; true if all is well.
 */
export function checkForm(form: HTMLFormElement): boolean {
  clearFieldErrors(form);
  const bad: Array<{ field: Field; text: string }> = [];
  for (const el of Array.from(form.elements)) {
    if (!isField(el) || !checked(el)) continue;
    const text = problemOf(el);
    // One message per radio group.
    if (text && !(el.type === 'radio' && bad.some((b) => b.field.name === el.name))) {
      bad.push({ field: el, text });
    }
  }
  if (bad.length === 0) return true;
  for (const b of bad) markField(b.field, b.text);
  const summary = `Not sent: ${bad.map((b) => `${labelText(b.field)}: ${b.text}`).join(' ')}`;
  const message = formMessage(form);
  if (message) {
    message.textContent = summary;
    message.classList.add('error');
  }
  const first = bad[0]?.field;
  if (first) reveal(first);
  return false;
}

export interface Issue {
  path: string;
  message: string;
  /** The field's own name, when the path is an id (custom fields). */
  label?: string;
}

/** Finds the field in `form` a server issue is about: its name, or the path's first part. */
function fieldFor(form: HTMLFormElement, path: string): Field | null {
  for (const name of [path, path.split('.')[0] ?? '']) {
    if (!name) continue;
    const found = form.querySelector(`[name="${CSS.escape(name)}"]`);
    if (isField(found) && found.type !== 'hidden') return found;
  }
  return null;
}

/**
 * Shows the server's refusals under the fields they are about. Returns the
 * summary line (every issue, by the field's label), and moves to the first
 * marked field if any.
 */
export function showFieldIssues(form: HTMLFormElement | null, issues: Issue[]): string {
  if (form) clearFieldErrors(form);
  const parts: string[] = [];
  let first: Field | null = null;
  for (const issue of issues) {
    const field = form ? fieldFor(form, issue.path) : null;
    const name = issue.label ?? (field ? labelText(field) : issue.path || 'This form');
    const text = issue.message.replace(/^./, (c) => c.toUpperCase()).replace(/([^.!?])$/, '$1.');
    if (field) {
      markField(field, text);
      first ??= field;
    }
    parts.push(`${name}: ${text}`);
  }
  if (first) reveal(first);
  return `Not saved: ${parts.join(' ')}`;
}

// A field being corrected loses its message as soon as it passes.
document.addEventListener('input', (event) => {
  const field = event.target;
  if (isField(field) && field.getAttribute('aria-invalid') === 'true' && field.validity.valid) {
    clearField(field);
  }
});

// Every admin form: our checks instead of the browser's bubbles. A form added
// later (Load more) is switched over when one of its buttons is pressed,
// before the browser would check it.
for (const form of Array.from(document.forms)) form.noValidate = true;
window.addEventListener(
  'click',
  (event) => {
    const button = event.target instanceof Element ? event.target.closest('button, input') : null;
    if (
      (button instanceof HTMLButtonElement || button instanceof HTMLInputElement) &&
      button.form
    ) {
      button.form.noValidate = true;
    }
  },
  true,
);

// Before any page script's own submit handler (capture, on window): a form
// that fails its checks goes nowhere and says why.
window.addEventListener(
  'submit',
  (event) => {
    const form = event.target;
    if (!(form instanceof HTMLFormElement)) return;
    if ((event as SubmitEvent).submitter?.hasAttribute('formnovalidate')) return;
    if (!checkForm(form)) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  },
  true,
);
