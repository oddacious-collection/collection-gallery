/**
 * The public data-access layer and request pipeline (INV-1, ARC-01, ARC-02).
 *
 * This is the ONLY core module the public Worker may import besides config,
 * headers and errors (enforced by ESLint and `npm run check:bundle`). Every
 * query here selects allowlisted public fields from public rows only.
 */
import { inArray } from 'drizzle-orm';
import {
  ConfigError,
  PublicConfigSchema,
  isLocalHostname,
  loadConfig,
  type PublicConfig,
} from '../config.ts';
import { errorResponse, logEvent } from '../errors.ts';
import { withSecurityHeaders } from '../headers.ts';
import { isUncounted } from '../no-count.ts';
import { settings } from '../db/schema.ts';
import { recordRequest } from './analytics.ts';
import { visitorFromRequest } from './contact.ts';
import { logRequest, takeRule, type RequestLogBindings } from '../seclog.ts';
import {
  cachedPage,
  defaultCache,
  edgeCacheFor,
  pageKey,
  renderOnce,
  storePage,
  type Rendered,
} from './edge-cache.ts';
import { cacheableAddress } from './cache-keys.ts';
import { mediaNotFound } from './media.ts';
import { SEARCH_PHOTO_HEADER, fromSearchResults } from './search-hosts.ts';
import { currentPublicVersion } from './public-version.ts';
import { bindPublicReads, drizzleRead, type PublicReadDb } from './read-session.ts';

// ---------------------------------------------------------------- data access

export {
  getPublicItemBySlug,
  listPublicItems,
  type PublicItem,
  type PublicItemLookup,
  type PublicItemPage,
} from './items.ts';
export {
  SEARCH_MAX_QUERY,
  SEARCH_MAX_RESULTS,
  categoryCovers,
  categoryTrail,
  contextPosition,
  getPublicItemDetail,
  listCategoryIndex,
  listContextCards,
  listContextItems,
  LIST_SORTS,
  MAX_FILTER_VALUES,
  listPublicCategories,
  listSitemap,
  sitemapPaths,
  type SitemapData,
  listPublicFilterFields,
  listPublicTags,
  publicTagRedirect,
  shufflePick,
  searchResultIds,
  toFtsQuery,
  type CardPage,
  type CategoryIndexEntry,
  type ListContext,
  type ListFilters,
  type ListSort,
  type PublicFilterField,
  type PublicTag,
  type PublicCard,
  type PublicCategory,
  type PublicImage,
  type PublicVideo,
  type PublicImageSource,
  type PublicItemDetail,
} from './catalog.ts';
export {
  EDGE_MEDIA_MAX_BYTES,
  MEDIA_CACHE_CONTROL,
  mediaNotFound,
  parseRange,
  servePublicMedia,
} from './media.ts';
export {
  EDGE_CC_HEADER,
  EDGE_KEY_PREFIX,
  EDGE_STATUS_HEADER,
  EDGE_STORED_HEADER,
  cachedPage,
  defaultCache,
  edgeCacheFor,
  pageCacheable,
  pageKey,
  renderOnce,
  storable,
  storePage,
  type EdgeCache,
  type Rendered,
  type SharedAnswer,
} from './edge-cache.ts';
export {
  TRACKING_PARAMS,
  cacheableAddress,
  isTrackingParam,
  type CacheClass,
  type CacheableAddress,
} from './cache-keys.ts';
export {
  PUBLIC_VERSION_CHECK_MS,
  PUBLIC_VERSION_DC_COPY_MS,
  PUBLIC_VERSION_STALE_MS,
  PUBLIC_VERSION_TABLES,
  currentPublicVersion,
  publicVersionTriggerNames,
  knownPublicVersion,
  resetPublicVersionForTests,
  stampUsable,
  type PublicVersionDeps,
  type PublicVersionStamp,
} from './public-version.ts';
// Train 8 lane D: D1 read replication, one read session per request.
export {
  bindPublicReads,
  drizzleRead,
  openPublicReads,
  publicReadStamp,
  publicReadsFor,
  readsAtLeast,
  type PublicReadDb,
} from './read-session.ts';
export { hotlinkAllowed, hotlinkRefused } from './hotlink.ts';
export { SEARCH_PHOTO_HEADER, SEARCH_RESULT_ORIGINS, fromSearchResults } from './search-hosts.ts';
export {
  ContactForm,
  DAILY_NOTIFY,
  DAILY_STORE,
  MIN_FILL_SECONDS,
  defang,
  formTimeOk,
  formTimeToken,
  handleContact,
  headerSafe,
  parsePhotoLink,
  recordBurst,
  verifyTurnstile,
  visitorFromRequest,
  type ContactEnv,
  type ContactOutcome,
  type Visitor,
} from './contact.ts';
export { compareTagNames, sortByTagName, sortTagNames } from '../tag-order.ts';
export { getPublicPage, type PublicPage } from './pages.ts';
export { SIMILAR_MAX, SIMILAR_ROW, similarItems } from './similar.ts';
export { PAGE_SLUGS, type PageSlug } from './page-defaults.ts';
export {
  AI_TRAINING_CRAWLERS,
  DESCRIPTION_MAX,
  categoryFallback,
  itemDescription,
  itemSearchDescription,
  jsonLd,
  robotsTxt,
  SECURITY_TXT_EXPIRES,
  securityTxt,
  sitemapXml,
  summarize,
  type SitemapEntry,
} from './seo.ts';
export {
  LICENSE_INFO,
  SITE_DEFAULT_LICENSE,
  isLicense,
  resolveLicense,
  type License,
  type LicenseInfo,
} from '../licenses.ts';
export {
  SHUFFLE_CODE,
  SURPRISE_HEADER,
  newShuffleCode,
  shuffleOrder,
  shuffleSpot,
} from './shuffle.ts';
export {
  LIMIT_ACTIONS,
  VISITOR_LIMITS,
  decide,
  emptyState,
  isRecentSearch,
  noteRecentSearch,
  RECENT_SEARCH_MS,
  RECENT_SEARCH_MAX,
  RECENT_SEARCH_KEEP_FROM,
  forgetAt,
  limiterName,
  worthKeeping,
  type ActionState,
  type Decision,
  type LimitAction,
  type Tier,
} from '../visitor-limit.ts';
export { recordLimitBlock } from './limit-events.ts';
export {
  MAX_DISTINCT_PER_DAY,
  OTHER,
  VISITOR_TEXT_RETENTION_DAYS,
  count,
  dayOf,
  featureUse,
  isLikelyBot,
  recordRequest,
  recordSearchMiss,
  recordView,
  recordVisit,
  referrerHostOf,
  searchTerm,
  whereFrom,
  type Metric,
  type Where,
} from './analytics.ts';
// Train 8 lane C: batched counts (analytics.ts).
export {
  BEACON_MAX_VIEWS,
  queueCounts,
  queueView,
  queueVisit,
  type QueuedCount,
} from './analytics.ts';
export { likeCount, likeItem, likedToday } from './likes.ts';
/** The owner's "don't count me" cookie (D-211): every count but likes asks this first. */
export { isUncounted } from '../no-count.ts';
/** The app's note of which rule refused a request, for the security log (M7 step 2). */
export { RULE_HEADER } from '../seclog.ts';
export { visitorOf } from '../contact-backoff.ts';
export { escapeHtml, markdownToText, renderInline, renderMarkdown, safeHref } from './markdown.ts';

/** Settings keys that may appear on public pages. Everything else is admin-only. */
export const PUBLIC_SETTING_KEYS = [
  'site_name',
  'owner_name',
  'default_license',
  'contact_enabled',
  // Like counts on the public site (ANL-03); off unless the owner turns it on.
  'like_count_public',
] as const;
export type PublicSettingKey = (typeof PUBLIC_SETTING_KEYS)[number];
export type PublicSettings = Partial<Record<PublicSettingKey, string>>;

export async function getPublicSettings(db: PublicReadDb): Promise<PublicSettings> {
  const rows = await drizzleRead(db)
    .select({ key: settings.key, value: settings.value })
    .from(settings)
    .where(inArray(settings.key, [...PUBLIC_SETTING_KEYS]));
  const out: PublicSettings = {};
  for (const row of rows) {
    if ((PUBLIC_SETTING_KEYS as readonly string[]).includes(row.key)) {
      out[row.key as PublicSettingKey] = row.value;
    }
  }
  return out;
}

// ----------------------------------------------------------- request pipeline

export type FetchHandler<Env> = (
  request: Request,
  env: Env,
  ctx: ExecutionContext,
) => Promise<Response>;

/** Public routes are read-only, except the contact form (CON-01), which also takes POST. */
const ALLOWED_METHODS = new Set(['GET', 'HEAD']);
const CONTACT_PATH = '/contact';
/** The view and visit beacon (ANL-01, ANL-04) and likes (ANL-03): the only other paths that take POST. */
export const BEACON_PATH = '/beacon';
export const LIKE_PATH = '/like';
/** The busy page (I-2, lane B): the pipeline fetches it from the app; from outside it is a 404. */
export const BUSY_PATH = '/busy';
/**
 * Pages that are the busy page (lane B: `busy.astro`, and `500.astro`, which
 * Astro also serves as `/500`): from outside, the ordinary 404 (I-2).
 */
const INTERNAL_PATHS = new Set([BUSY_PATH, '/500']);
/** An address no page has, for the ordinary 404 (an outside request for /busy). */
const NOT_FOUND_PATH = '/__cg-not-found';
/**
 * Never counted by rec. 5's limit: their own limits (search, Surprise me,
 * contact, likes, beacons) or no render (media files). `/feed` reaches the
 * count only for a search's feed (other feeds are cacheable addresses).
 */
const UNCOUNTED = ['/search', '/shuffle', '/contact', LIKE_PATH, BEACON_PATH, '/feed'];

export interface PublicPipelineOptions<Env = unknown> {
  /**
   * Running under `astro dev`. Only honoured when the environment is `local`
   * AND the request is for a loopback host, so a development build that was
   * deployed by mistake still sends the enforced CSP.
   */
  devServer?: boolean;
  /**
   * The database to count feature use in (M6 step 3, analytics.ts), after
   * each answer is ready. Left out, nothing is counted; nor is a browser with
   * the owner's "don't count me" cookie (D-211).
   */
  analytics?: (env: Env) => {
    db: D1Database;
    /** A rate limit per visitor: over it, that request simply isn't counted. */
    limiter: { limit(options: { key: string }): Promise<{ success: boolean }> };
  };
  /**
   * The security log's every-request tier (D-98, M7 step 2): each answer is
   * logged after it is ready. Left out (or without its bindings), nothing is
   * logged.
   */
  requestLog?: (env: Env) => RequestLogBindings | undefined;
  /**
   * The edge cache to use when EDGE_CACHE_SECONDS turns caching on (M7 step
   * 5). Left out: the data centre's own (`caches.default`). Tests pass theirs.
   */
  cache?: () => Cache | null;
  /**
   * The database holding the public change counter (Train 8, I-1). Given,
   * the pipeline confirms the counter once per request before routing, so
   * `knownPublicVersion()` is as fresh as it can be inside the app, and
   * binds the request's read session to it (lane D: `publicReadsFor`). Left
   * out (tests), nothing is confirmed and pages read the main database.
   */
  publicVersion?: (env: Env) => { db: D1Database };
  /**
   * Rec. 5 (Train 8): a per-visitor limit on renders the edge cache couldn't
   * answer (pages, feed fragments, embeds, the sitemap, 404s). Over it: the
   * busy page as 429. Left out, nothing is limited.
   */
  renderLimiter?: (env: Env) => { limit(options: { key: string }): Promise<{ success: boolean }> };
  /**
   * The deployed Worker's version id (the `version_metadata` binding): part of
   * every cache key, so a deploy or rollback makes old copies unreachable.
   */
  deployVersion?: (env: Env) => string | undefined;
  /** The clock (tests). */
  now?: () => number;
}

export function createPublicPipeline<Env extends object>(
  app: FetchHandler<Env>,
  options: PublicPipelineOptions<Env> = {},
): FetchHandler<Env> {
  return async (request, env, ctx) => {
    /** Every answer passes through here, so every request is logged. */
    const finish = (response: Response, rule = ''): Response => {
      const bindings = options.requestLog?.(env);
      if (bindings) {
        ctx.waitUntil(
          logRequest(bindings, request, { worker: 'public', status: response.status, rule }),
        );
      }
      return response;
    };
    let config: PublicConfig;
    try {
      config = loadConfig(PublicConfigSchema, env);
    } catch (err) {
      const fields = err instanceof ConfigError ? err.fields.join(',') : 'unknown';
      logEvent('error', 'config_invalid', { worker: 'public', fields });
      return finish(
        withSecurityHeaders(errorResponse(500), { host: 'public', environment: 'production' }),
        'config',
      );
    }
    const devServer =
      options.devServer === true &&
      config.ENVIRONMENT === 'local' &&
      isLocalHostname(new URL(request.url).hostname);
    const url = new URL(request.url);
    const path = url.pathname;
    // `www.<domain>` only sends visitors to the site itself (§3.1, D-126):
    // the same address on the public origin, with the usual headers (HSTS
    // among them). The target is fixed, so it can't become an open redirect.
    if (!devServer && url.hostname === `www.${new URL(config.PUBLIC_ORIGIN).hostname}`) {
      const read = request.method === 'GET' || request.method === 'HEAD';
      return finish(
        withSecurityHeaders(
          new Response(null, {
            status: read ? 301 : 308,
            headers: { Location: `${config.PUBLIC_ORIGIN}${path}${url.search}` },
          }),
          { host: 'public', environment: config.ENVIRONMENT },
        ),
      );
    }
    // Any other hostname (one attached by mistake later, say) gets a plain
    // 404 rather than the whole site without the www and media rules (M7
    // review: fail closed). Local runs use whatever host they're given.
    if (
      config.ENVIRONMENT !== 'local' &&
      url.origin !== config.PUBLIC_ORIGIN &&
      url.origin !== config.MEDIA_ORIGIN
    ) {
      return finish(
        withSecurityHeaders(errorResponse(404), {
          host: 'public',
          environment: config.ENVIRONMENT,
        }),
        'host',
      );
    }
    // Media on its own host (M7 step 4, D-66 (7)); the dev server serves one
    // host, as staging does (D-25).
    const mediaOrigin = devServer ? undefined : config.MEDIA_ORIGIN;
    const onMediaHost = mediaOrigin !== undefined && url.origin === mediaOrigin;
    const headerOpts = {
      host: 'public',
      environment: config.ENVIRONMENT,
      ...(devServer ? { devServer: true } : {}),
      // The media host: CORS for the public site only; pages: the media host in the CSP.
      ...(onMediaHost ? { corsOrigin: config.PUBLIC_ORIGIN } : mediaOrigin ? { mediaOrigin } : {}),
    } as const;

    const contact = path === CONTACT_PATH;
    const postable = !onMediaHost && (contact || path === BEACON_PATH || path === LIKE_PATH);
    if (!ALLOWED_METHODS.has(request.method) && !(postable && request.method === 'POST')) {
      return finish(
        withSecurityHeaders(errorResponse(405, { Allow: 'GET, HEAD' }), headerOpts),
        'method',
      );
    }
    const now = options.now ?? Date.now;
    const cache = options.cache ? options.cache() : defaultCache();
    // The change counter (I-1): confirmed before routing, at most every ~2 s
    // per isolate (public-version.ts). Never throws.
    const stamp = options.publicVersion
      ? await currentPublicVersion({
          db: options.publicVersion(env).db,
          cache,
          waitUntil: (p) => ctx.waitUntil(p),
          origin: config.PUBLIC_ORIGIN,
          now,
        })
      : null;
    // Read replication (lane D, read-session.ts): every public read of this
    // request goes to one session started from the counter's bookmark, so
    // nothing it reads is older than the value its copies are keyed by.
    // Writes keep using the database binding (the main database).
    if (options.publicVersion) bindPublicReads(ctx, options.publicVersion(env).db, stamp, now());
    // PUB-13: only embed pages may be framed by other websites.
    const embeddable = path.startsWith('/embed/');
    // Once media has its own host, it serves files only, and the public
    // host serves none (ABU-03): the same 404 as a file that isn't public.
    const media = path.startsWith('/media/');
    // The media host answers `/media/<key>` and nothing deeper or shorter
    // (M7 review: `/media/a/b` reached the site's own 404 page there).
    const mediaFile = /^\/media\/[^/]+$/.test(path);
    const wrongHost = onMediaHost ? !mediaFile : mediaOrigin !== undefined && media;
    const read = request.method === 'GET' || request.method === 'HEAD';
    // Pages, feed fragments, embeds and the sitemap kept at the edge, in
    // their one clean form (cache-keys.ts; Train 8 lane A2).
    const address = !wrongHost && !onMediaHost && read ? cacheableAddress(url) : null;
    // The edge cache is on (EDGE_CACHE_SECONDS, a Cache API and the counter)
    // for answers that are keyed by the counter: those pages and media files.
    const cachingOn =
      Boolean(config.EDGE_CACHE_SECONDS) && cache !== null && options.publicVersion !== undefined;
    const needsKey = cachingOn && read && !wrongHost && (address !== null || mediaFile);
    const edge = needsKey
      ? edgeCacheFor(
          config.EDGE_CACHE_SECONDS,
          (p) => ctx.waitUntil(p),
          cache,
          stamp,
          now,
          options.deployVersion?.(env),
        )
      : null;

    /** The busy page (I-2), from the app, relabelled; errorResponse(503) if that fails too. */
    const busy = async (status: 503 | 429, rule: string): Promise<Rendered> => {
      let page: Response | null = null;
      try {
        const answer = takeRule(
          await app(new Request(`${url.origin}${BUSY_PATH}`), env, ctx),
        ).response;
        if (answer.status === 503) page = answer;
        else await answer.body?.cancel();
      } catch {
        // fall through to the plain 503
      }
      const base = page ?? errorResponse(503);
      const headers = new Headers(base.headers);
      headers.set('cache-control', 'no-store');
      headers.delete('retry-after');
      return { rule, response: new Response(base.body, { status, headers }) };
    };
    /**
     * The app's answer, but never a server error (I-2): Astro serves our
     * 500.astro (the busy page) with status 500 whatever it sets, and an API
     * route that throws (media, likes) answers a bare 500. Both become the
     * busy page with 503 (seen in the Train 8 staging load test). 503 itself
     * (the busy page, its own refusals) passes through.
     */
    const fromApp = async (appRequest: Request): Promise<Rendered> => {
      const out = takeRule(await app(appRequest, env, ctx));
      if (out.response.status < 500 || out.response.status === 503) return out;
      await out.response.body?.cancel();
      return busy(503, out.rule === 'busy' ? 'busy' : 'error');
    };
    /** Rec. 5: may this visitor have one more uncached render? Fails open. */
    const renderAllowed = async (): Promise<boolean> => {
      const limiter = options.renderLimiter?.(env);
      if (!limiter) return true;
      try {
        const key = `render:${visitorFromRequest(request).visitor}`;
        return (await limiter.limit({ key })).success;
      } catch (err) {
        logEvent('warn', 'render_limiter_failed', {
          error: err instanceof Error ? err.name : 'error',
        });
        return true;
      }
    };
    const limited = () => busy(429, 'limit:render');
    /** HEAD answers are the GET answer without its body. */
    const headOnly = (r: Rendered): Rendered => {
      if (request.method !== 'HEAD') return r;
      void r.response.body?.cancel();
      return {
        rule: r.rule,
        response: new Response(null, { status: r.response.status, headers: r.response.headers }),
      };
    };

    const deliver = ({ rule, response }: Rendered): Response => {
      if (options.analytics && !isUncounted(request, config.ENVIRONMENT)) {
        const { db, limiter } = options.analytics(env);
        const allowed = async () =>
          (await limiter.limit({ key: `count:${visitorFromRequest(request).visitor}` })).success;
        ctx.waitUntil(
          recordRequest(db, request, response.status, new Date(), allowed).catch((err: unknown) =>
            logEvent('warn', 'analytics_not_recorded', {
              error: err instanceof Error ? err.name : 'error',
            }),
          ),
        );
      }
      return finish(
        withSecurityHeaders(
          response,
          embeddable
            ? { ...headerOpts, embeddable }
            : contact
              ? { ...headerOpts, turnstile: true }
              : // A photo on a Google or Bing result page (D-218): the media
                // route's note, and the request itself, checked again here.
                mediaFile &&
                  response.headers.get(SEARCH_PHOTO_HEADER) === '1' &&
                  fromSearchResults(request)
                ? { ...headerOpts, searchPhoto: true }
                : headerOpts,
        ),
        rule,
      );
    };

    try {
      let result: Rendered;
      if (wrongHost) {
        result = { rule: '', response: mediaNotFound() };
      } else if (address?.redirect) {
        // An unknown parameter on a cacheable page: the clean address, from
        // the address alone (no database, no render, not counted).
        result = {
          rule: '',
          response: new Response(null, {
            status: 301,
            // An hour in browsers and shared caches: never "forever".
            headers: { Location: address.redirect, 'Cache-Control': 'public, max-age=3600' },
          }),
        };
      } else if (INTERNAL_PATHS.has(path) && read) {
        // The busy page is for the pipeline only (I-2): from outside, the
        // ordinary 404, so nobody can fill the error alert with it.
        result = (await renderAllowed())
          ? await fromApp(new Request(`${url.origin}${NOT_FOUND_PATH}`))
          : await limited();
      } else if (needsKey && !edge) {
        // The counter hasn't been confirmed for 60 s (or ever): nothing that
        // is keyed by it may be served or rendered (INV-1).
        result = await busy(503, 'busy');
      } else if (address) {
        // Rendered from the clean address, as a GET (HEAD is served from it).
        const appRequest =
          request.method === 'GET'
            ? new Request(address.url, request)
            : new Request(address.url, { method: 'GET', headers: request.headers });
        const hit = edge ? await cachedPage(edge, address.url) : null;
        if (hit) result = headOnly({ rule: '', response: hit });
        else if (!(await renderAllowed())) result = await limited();
        else if (edge) {
          const out = await renderOnce(pageKey(edge, address.url), async () => fromApp(appRequest));
          if (out.store) storePage(edge, address.url, out.store);
          result = headOnly(out);
        } else {
          result = headOnly(await fromApp(appRequest));
        }
      } else if (read && !media && !UNCOUNTED.some((p) => path === p || path.startsWith(`${p}/`))) {
        // Any other render (unknown addresses and their 404s).
        result = (await renderAllowed()) ? await fromApp(request) : await limited();
      } else {
        // Search, Surprise me, contact, likes, beacons, media files: their
        // own limits, never counted here. The app's note of which rule
        // refused the request, if any (seclog.ts).
        result = await fromApp(request);
      }
      return deliver(result);
    } catch {
      logEvent('error', 'public_unhandled_error', { method: request.method });
      // An overloaded database during a render: the busy page (I-2), not a bare 500.
      return deliver(await busy(503, 'error'));
    }
  };
}
export {
  SEARCH_MEMORY_SECONDS,
  rememberSearch,
  searchKey,
  searchSignature,
  type RememberedSearch,
  type SearchMemoryDeps,
} from './search-memory.ts';
export {
  RSS_ITEMS,
  listRssItems,
  rssDate,
  rssXml,
  xmlText,
  type RssChannel,
  type RssEntry,
  type RssItem,
} from './rss.ts';
// Train 8 lane B: site-wide data in isolate memory under the change counter.
export {
  knownPublicItemSlugs,
  loadPublicItemSlugs,
  remembered,
  rememberedOnly,
  type SiteMemoryName,
} from './site-memory.ts';
