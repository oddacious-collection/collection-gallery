/**
 * The one order for tags everywhere they're shown (D-92): alphabetical,
 * ignoring capitals and accents, with numbers compared as numbers ("C2"
 * before "C10"). Ties (names equal apart from capitals or accents) fall back
 * to plain code-point order so the result is always the same. Shared by
 * both Workers; the admin's browser scripts use the same Collator options.
 */
const collator = new Intl.Collator('en', { sensitivity: 'base', numeric: true });

export function compareTagNames(a: string, b: string): number {
  return collator.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0);
}

export function sortTagNames(names: readonly string[]): string[] {
  return [...names].sort(compareTagNames);
}

/** Sort objects with a `name` by that name, in the tag order. */
export function sortByTagName<T extends { name: string }>(rows: readonly T[]): T[] {
  return [...rows].sort((x, y) => compareTagNames(x.name, y.name));
}
