/** Small helpers shared by Browse and the review scroll (Train 1, admin browsing). */

/** The editor's address, with the way back to `back` (checked again there: safeReturnPath). */
export function editHref(itemId: string, back: string): string {
  return `/items/${encodeURIComponent(itemId)}?back=${encodeURIComponent(back)}`;
}

/** The anchor of an item's tile or card, so "Back to …" returns to it. */
export function itemAnchor(itemId: string): string {
  return `item-${itemId}`;
}

/** "1 item", "12 items". */
export function itemCount(n: number): string {
  return `${n.toLocaleString('en-US')} item${n === 1 ? '' : 's'}`;
}
