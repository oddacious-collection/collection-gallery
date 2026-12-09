/**
 * Is this answer Cloudflare's managed robots.txt, and nothing else? (D-142)
 *
 * With Bot Preference Sync on (launch step B8), Cloudflare answers
 * `/robots.txt` on every host in the zone with its own managed file, before
 * Access. So the admin host's `/robots.txt` answers an anonymous visitor with
 * 200 instead of Access's login redirect. The smoke tests accept that, and only
 * that: the file must be Cloudflare's managed block, holding only crawler
 * rules for the whole site (`/`), with nothing from our admin app (whose own
 * robots.txt has no managed block) and no paths, sitemaps or other lines that
 * could carry site data. Every other admin address must still be refused.
 */
const BEGIN = /^# BEGIN Cloudflare Managed content$/i;
const END = /^# END Cloudflare Managed content$/i;
// The only rules allowed: who they're for, Cloudflare's content signals, and
// allow or disallow the whole site.
const RULE =
  /^(User-agent: *[A-Za-z0-9*._-]+|Content-Signal: *[a-z-]+=[a-z]+(, *[a-z-]+=[a-z]+)*|(Allow|Disallow): *\/)$/;

export function isCloudflareManagedRobots(
  status: number,
  contentType: string | null,
  body: string,
): boolean {
  if (status !== 200 || !(contentType ?? '').startsWith('text/plain')) return false;
  const lines = body.replace(/\r\n?/g, '\n').split('\n');
  let state: 'before' | 'inside' | 'after' = 'before';
  let rules = 0;
  for (const raw of lines) {
    const line = raw.trim();
    if (BEGIN.test(line)) {
      if (state !== 'before') return false;
      state = 'inside';
    } else if (END.test(line)) {
      if (state !== 'inside') return false;
      state = 'after';
    } else if (line === '' || line.startsWith('#')) {
      continue;
    } else if (state !== 'inside' || !RULE.test(line)) {
      // A rule outside the managed block is someone else's (our app's), and
      // anything but a whole-site rule could name a path.
      return false;
    } else {
      rules++;
    }
  }
  return state === 'after' && rules > 0;
}
