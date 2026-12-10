/**
 * `sizes` for public photos (NFR-01, MED-05): how wide each photo is drawn,
 * so the browser fetches the smallest file that's sharp enough.
 *
 * Two rules, found with Lighthouse's phone (Train 5 lane J):
 *
 * 1. Say the real width. The old values said "half the screen" for a grid
 *    card that is a little less (padding, gap, border) and "the whole
 *    screen" for a carousel photo inside a padded card. Over-stating it
 *    made phones fetch the next file up, often twice the bytes.
 *
 * 2. On phones, about 1.6–2× sharpness is enough. The browser multiplies
 *    `sizes` by the screen's pixel density (3 on most phones) and fetches a
 *    file at least that wide: a 1200 px file for a photo drawn 340 px wide.
 *    Past about 2× the eye can't tell on a phone-sized photo, and it costs
 *    the main photo's load time. So below `PHONE_MAX` the width is scaled
 *    down on denser screens, band by band (each band's factor uses its
 *    lowest density, so no screen gets less than PHONE_DENSITY). The
 *    full-screen viewer is not capped: tapping a photo still gets full
 *    resolution. Wider screens are not capped.
 *
 * Media conditions in `sizes` are standard (Chrome, Safari 16+, Firefox).
 * Nothing here runs in the browser: these are attribute strings.
 */

/** The sharpness phones get, in device pixels per CSS pixel (see 2). */
export const PHONE_DENSITY = 1.6;

/** Lowest density of each band; the last band (below 1.75) is not scaled. */
const BANDS = [2.75, 2.25, 1.75] as const;

/** `width` (a CSS length or calc() body) scaled for each density band. */
function capped(width: string): string {
  return BANDS.map((d) => {
    const f = Math.round((PHONE_DENSITY / d) * 1000) / 1000;
    return `(min-resolution: ${d}dppx) calc((${width}) * ${f})`;
  })
    .concat(`calc(${width})`)
    .join(', ');
}

/**
 * A photo in an item's carousel (item page and feed). On phones it spans the
 * card: the screen less main's padding (1rem each side), the card's
 * (0.75rem) and its 1 px borders, 3.625rem in all. From 46rem the feed is
 * 46rem wide, so the photo is 44rem.
 */
export const CAROUSEL_SIZES = `(min-width: 46rem) 44rem, ${capped('100vw - 3.625rem')}`;

/**
 * A card or tile in a two-column grid on phones (CardGrid, masonry,
 * CategoryTiles): half of the screen less main's padding (2rem), the gap
 * (0.875rem), the card's padding (1rem) and borders: 50vw − 2.5rem. Below
 * 20.8rem the grid is one column (minimum 9rem each), not capped: rare, and
 * a single column is the card's whole width. Wider screens keep the
 * existing values (`wide`).
 */
export function gridSizes(wide: string): string {
  return `${wide}, (max-width: 20.8rem) calc(100vw - 3.25rem), ${capped('50vw - 2.5rem')}`;
}

export const CARD_SIZES = gridSizes('(min-width: 70rem) 16rem, (min-width: 40rem) 30vw');
export const SMALL_TILE_SIZES = gridSizes('(min-width: 70rem) 13rem, (min-width: 40rem) 25vw');
