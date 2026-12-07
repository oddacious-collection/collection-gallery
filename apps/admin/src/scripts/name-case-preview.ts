/**
 * Shows, under a category name box, the name as it will be saved with the
 * capitals rule (`nameCase`, owner 2026-12-06): "Will be saved as “Rocks of
 * the Moon”." Shown only when it differs from what was typed. The line is
 * tied to its box with `aria-describedby`. Text is set with textContent only
 * (Trusted Types).
 *
 * Markup: <input data-name-case …>. Boxes made by other scripts call
 * `attachNameCasePreview` themselves.
 */
import { nameCase } from '@cg/core/name-case';

let ids = 0;

/** As the server cleans a name before the rule (D-77): NFC, spaces squeezed. */
function cleaned(value: string): string {
  return value.normalize('NFC').replace(/\s+/g, ' ').trim();
}

export function attachNameCasePreview(input: HTMLInputElement): void {
  if (input.dataset['nameCaseReady'] !== undefined) return;
  input.dataset['nameCaseReady'] = '';
  const line = document.createElement('p');
  line.className = 'hint';
  line.id = `name-case-${++ids}`;
  line.hidden = true;
  input.parentNode?.insertBefore(line, input.nextSibling);
  const described = (input.getAttribute('aria-describedby') ?? '').split(' ').filter(Boolean);
  input.setAttribute('aria-describedby', [...described, line.id].join(' '));
  const update = () => {
    const typed = cleaned(input.value);
    const saved = nameCase(typed);
    const differs = typed !== '' && saved !== typed;
    line.hidden = !differs;
    line.textContent = differs ? `Will be saved as “${saved}”.` : '';
  };
  input.addEventListener('input', update);
  update();
}

document.querySelectorAll<HTMLInputElement>('input[data-name-case]').forEach(attachNameCasePreview);
