/**
 * Reads a JSONC file (JSON with comments and trailing commas), such as the
 * Workers' wrangler.jsonc, without a dependency: comments and trailing commas
 * outside strings are removed, then JSON.parse does the rest.
 */
import { readFileSync } from 'node:fs';

/** Calls `visit` for each character outside strings; strings are copied as they are. */
function outsideStrings(
  text: string,
  visit: (i: number, emit: (s: string) => void) => number,
): string {
  let out = '';
  const emit = (s: string) => {
    out += s;
  };
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j;
      continue;
    }
    i = visit(i, emit);
  }
  return out;
}

export function parseJsonc(text: string): unknown {
  const noComments = outsideStrings(text, (i, emit) => {
    if (text[i] === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      emit('\n');
      return i;
    }
    if (text[i] === '/' && text[i + 1] === '*') {
      i += 2;
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++;
      return i + 1;
    }
    emit(text[i] ?? '');
    return i;
  });
  const noTrailingCommas = outsideStrings(noComments, (i, emit) => {
    if (noComments[i] === ',' && /^\s*[}\]]/.test(noComments.slice(i + 1))) return i;
    emit(noComments[i] ?? '');
    return i;
  });
  return JSON.parse(noTrailingCommas);
}

export function readJsonc(file: string | URL): unknown {
  return parseJsonc(readFileSync(file, 'utf8'));
}
