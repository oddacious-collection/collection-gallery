/**
 * The owner's "don't count me" cookie (D-211): its name, and the one question
 * the public Worker asks about it. The admin Worker sets it
 * (admin/no-count.ts); the public and media hosts never set or change it.
 *
 * It says "leave this browser out of the visitor statistics" and nothing
 * else: a fixed value, no identity, no token. It must never unlock, show or
 * change anything, because anyone can send it. A stranger who forges it only
 * leaves themselves uncounted. So: read it only here, only to skip a count,
 * never to choose what an answer says (cached copies are shared by everyone).
 */
/**
 * One name per environment (its validated ENVIRONMENT), so staging and
 * production never affect each other. Browsers accept a `__Secure-` name only
 * with `Secure` over HTTPS (ASVS V3.3.1); local runs have no HTTPS.
 */
export function noCountCookieName(environment: string): string {
  if (environment === 'local') return 'cg_nocount_local';
  return environment === 'production'
    ? '__Secure-cg_nocount'
    : `__Secure-cg_nocount_${environment}`;
}

/** True if this browser asked to be left out of the visitor statistics. */
export function isUncounted(request: Request, environment: string): boolean {
  const wanted = `${noCountCookieName(environment)}=1`;
  return (request.headers.get('cookie') ?? '').split(';').some((c) => c.trim() === wanted);
}
