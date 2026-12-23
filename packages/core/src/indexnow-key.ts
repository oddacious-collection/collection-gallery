/**
 * The site's IndexNow key (D-220): proof to the search engines that whoever
 * sends them this site's addresses runs the site. They check it against
 * `/<key>.txt` on the public host (apps/public/public/), so it is readable by
 * anyone and not a secret; all it allows is telling search engines to look at
 * addresses on this site. To change it: a new value here and a file with the
 * new name and content; `npm run check:bundle` checks that the two agree.
 */
export const INDEXNOW_KEY = '5bd257a0857412a0b39f9361b85eb98f'; // gitleaks:allow (public by design)
