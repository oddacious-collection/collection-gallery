/**
 * Hotlink protection for public photo and video files (MED-11). A file is
 * served when the request has no Referer (typed address, privacy-minded
 * browsers, most crawlers), when the Referer is one of our own hosts (our
 * pages and our embeds, PUB-13), or when it comes from a known link-preview
 * or search crawler. Anything else, another website showing our files on its
 * own pages, gets 403. One exception, photos only: Google's and Bing's result
 * pages (search-hosts.ts, D-218), decided in the media route.
 *
 * The check runs before the file is looked up and answers the same for every
 * key, so it says nothing about whether a file exists or is public (PUB-15).
 */
import { RULE_HEADER } from '../seclog.ts';

/** Link previews and search engines, by user agent (case-insensitive). */
const ALLOWED_AGENTS =
  /facebookexternalhit|facebot|twitterbot|slackbot|slack-imgproxy|discordbot|linkedinbot|whatsapp|telegrambot|pinterest|redditbot|mastodon|bluesky|embedly|skypeuripreview|applebot|googlebot|google-inspectiontool|bingbot|duckduckbot|yandex/i;

export function hotlinkAllowed(request: Request, ownOrigins: readonly string[]): boolean {
  const referer = request.headers.get('referer');
  if (!referer) return true;
  let origin: string;
  try {
    origin = new URL(referer).origin;
  } catch {
    return false;
  }
  if (ownOrigins.includes(origin)) return true;
  return ALLOWED_AGENTS.test(request.headers.get('user-agent') ?? '');
}

export function hotlinkRefused(): Response {
  return new Response('Forbidden\n', {
    status: 403,
    headers: {
      'content-type': 'text/plain; charset=utf-8',
      'cache-control': 'no-store',
      // For the security log only; the pipeline takes it off (seclog.ts).
      [RULE_HEADER]: 'hotlink',
    },
  });
}
