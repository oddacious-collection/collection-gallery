/**
 * The public data-access layer and request pipeline (INV-1, ARC-01, ARC-02).
 *
 * This is the ONLY core module the public Worker may import besides config,
 * headers and errors (enforced by ESLint and `npm run check:bundle`). Every
 * query here selects allowlisted public fields from public rows only.
 */
import { inArray } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import {
  ConfigError,
  PublicConfigSchema,
  isLocalHostname,
  loadConfig,
  type PublicConfig,
} from '../config.ts';
import { errorResponse, logEvent } from '../errors.ts';
import { withSecurityHeaders } from '../headers.ts';
import { settings } from '../db/schema.ts';
import { recordRequest } from './analytics.ts';
import { visitorFromRequest } from './contact.ts';
import { logRequest, takeRule, type RequestLogBindings } from '../seclog.ts';
import { cachedPage, defaultCache, edgeCacheFor, pageCacheable, storePage } from './edge-cache.ts';
import { mediaNotFound } from './media.ts';
import { currentPublicVersion } from './public-version.ts';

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
  listContextCards,
  listContextItems,
  LIST_SORTS,
  MAX_FILTER_VALUES,
  MAX_AWAY,
  listPublicCategories,
  listSitemap,
  type SitemapData,
  listPublicFilterFields,
  listPublicTags,
  publicTagRedirect,
  shufflePick,
  searchResultIds,
  toFtsQuery,
  type CardPage,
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
  EDGE_STORED_HEADER,
  cachedPage,
  defaultCache,
  edgeCacheFor,
  pageCacheable,
  storable,
  storePage,
  type EdgeCache,
} from './edge-cache.ts';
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
export { hotlinkAllowed, hotlinkRefused } from './hotlink.ts';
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
  itemDescription,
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
export { SHUFFLE_CODE, newShuffleCode, shuffleOrder, shuffleSpot } from './shuffle.ts';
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
  notFoundPath,
  recordNotFound,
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
/** The app's note of which rule refused a request, for the security log (M7 step 2). */
export { RULE_HEADER } from '../seclog.ts';
export { visitorOf } from '../contact-backoff.ts';
export { escapeHtml, markdownToText, renderInline, renderMarkdown, safeHref } from './markdown.ts';

/** Settings keys that may appear on public pages. Everything else is admin-only. */
export const PUBLIC_SETTING_KEYS = [
  'site_name',
  'owner_name',
  'default_license',
  'slideshow_seconds',
  'contact_enabled',
  // Like counts on the public site (ANL-03); off unless the owner turns it on.
  'like_count_public',
] as const;
export type PublicSettingKey = (typeof PUBLIC_SETTING_KEYS)[number];
export type PublicSettings = Partial<Record<PublicSettingKey, string>>;

export async function getPublicSettings(db: D1Database): Promise<PublicSettings> {
  const rows = await drizzle(db)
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

export interface PublicPipelineOptions<Env = unknown> {
  /**
   * Running under `astro dev`. Only honoured when the environment is `local`
   * AND the request is for a loopback host, so a development build that was
   * deployed by mistake still sends the enforced CSP.
   */
  devServer?: boolean;
  /**
   * The database to count feature use and not-found addresses in (M6 step 3,
   * analytics.ts), after each answer is ready. Left out, nothing is counted.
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
   * `knownPublicVersion()` is as fresh as it can be inside the app. Left
   * out (tests), nothing is confirmed.
   */
  publicVersion?: (env: Env) => { db: D1Database };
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
    // The change counter (I-1): confirmed before routing, at most every ~2 s
    // per isolate (public-version.ts). Never throws.
    if (options.publicVersion) {
      await currentPublicVersion({
        db: options.publicVersion(env).db,
        cache: options.cache ? options.cache() : defaultCache(),
        waitUntil: (p) => ctx.waitUntil(p),
        origin: config.PUBLIC_ORIGIN,
      });
    }
    // PUB-13: only embed pages may be framed by other websites.
    const embeddable = path.startsWith('/embed/');
    // Once media has its own host, it serves files only, and the public
    // host serves none (ABU-03): the same 404 as a file that isn't public.
    const media = path.startsWith('/media/');
    // The media host answers `/media/<key>` and nothing deeper or shorter
    // (M7 review: `/media/a/b` reached the site's own 404 page there).
    const mediaFile = /^\/media\/[^/]+$/.test(path);
    const wrongHost = onMediaHost ? !mediaFile : mediaOrigin !== undefined && media;
    // Pages from the edge cache (M7 step 5; media files: media.ts).
    const edge =
      !wrongHost && !media && pageCacheable(path)
        ? edgeCacheFor(
            config.EDGE_CACHE_SECONDS,
            (p) => ctx.waitUntil(p),
            options.cache ? options.cache() : defaultCache(),
          )
        : null;
    try {
      const hit = edge ? await cachedPage(edge, request) : null;
      // The app's note of which rule refused the request, if any (seclog.ts).
      const { rule, response } = wrongHost
        ? { rule: '', response: mediaNotFound() }
        : hit
          ? { rule: '', response: hit }
          : takeRule(await app(request, env, ctx));
      if (edge && !hit) storePage(edge, request, response, rule);
      if (options.analytics) {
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
              : headerOpts,
        ),
        rule,
      );
    } catch {
      logEvent('error', 'public_unhandled_error', { method: request.method });
      return finish(withSecurityHeaders(errorResponse(500), headerOpts), 'error');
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
