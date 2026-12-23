/**
 * Search result pages that may show our photos (MED-11, D-218; owner
 * 2026-12-22): Google's and Bing's image results open the site's own file,
 * and with the usual rules that is a 403 or a photo the browser won't show.
 *
 * An exact list, compared with the Referer's whole origin: https, this host,
 * nothing else. Never "contains" or "ends with", so `google.com.evil.test`
 * and `notgoogle.com` aren't in it, and neither are Google hosts where
 * anyone can publish a page (sites.google.com, googleusercontent.com).
 * DuckDuckGo isn't listed: it shows Bing's copies, not our files.
 *
 * Google's search domains are the ones it publishes itself:
 * https://www.google.com/supported_domains (187 on 2026-12-22). One it adds
 * later simply keeps today's 403 until it is added here.
 */

/** What follows "www.google." in each of Google's search domains. */
const GOOGLE_DOMAINS = `
  ad ae al am as at az ba be bf bg bi bj bs bt by ca cat cd cf cg ch ci cl cm cn co.ao
  co.bw co.ck co.cr co.id co.il co.in co.jp co.ke co.kr co.ls co.ma co.mz co.nz co.th
  co.tz co.ug co.uk co.uz co.ve co.vi co.za co.zm co.zw com com.af com.ag com.ar com.au
  com.bd com.bh com.bn com.bo com.br com.bz com.co com.cu com.cy com.do com.ec com.eg
  com.et com.fj com.gh com.gi com.gt com.hk com.jm com.kh com.kw com.lb com.ly com.mm
  com.mt com.mx com.my com.na com.ng com.ni com.np com.om com.pa com.pe com.pg com.ph
  com.pk com.pr com.py com.qa com.sa com.sb com.sg com.sl com.sv com.tj com.tr com.tw
  com.ua com.uy com.vc com.vn cv cz de dj dk dm dz ee es fi fm fr ga ge gg gl gm gr gy hn
  hr ht hu ie im iq is it je jo kg ki kz la li lk lt lu lv md me mg mk ml mn mu mv mw ne
  nl no nr nu pl pn ps pt ro rs ru rw sc se sh si sk sm sn so sr st td tg tl tm tn to tt
  vu ws
`;

export const SEARCH_RESULT_ORIGINS: ReadonlySet<string> = new Set([
  ...GOOGLE_DOMAINS.trim()
    .split(/\s+/)
    .map((domain) => `https://www.google.${domain}`),
  'https://www.bing.com',
]);

/** Did a listed search result page ask for this file? (The Referer names it.) */
export function fromSearchResults(request: Request): boolean {
  const referer = request.headers.get('referer');
  if (!referer) return false;
  try {
    return SEARCH_RESULT_ORIGINS.has(new URL(referer).origin);
  } catch {
    return false;
  }
}

/**
 * The media route's note to the pipeline: this answer is a public photo asked
 * for by a search result page. The pipeline checks the request again itself,
 * then sends `Cross-Origin-Resource-Policy: cross-origin`; the note never
 * leaves the Worker, and never reaches a stored copy.
 */
export const SEARCH_PHOTO_HEADER = 'x-cg-search-photo';
