/**
 * Admin Worker request pipeline. Every request — pages, API and static
 * assets — passes through here (the admin Worker runs with
 * `assets.run_worker_first: true`):
 *
 *   config check → Access JWT (SEC-03) → method/CSRF check (SEC-04)
 *   → app → security headers (SEC-07) → the "don't count me" cookie (D-211)
 *
 * Every step fails closed with a generic error (SEC-12).
 */
import { ConfigError, loadConfig } from '../config.ts';
import { AdminConfigSchema, type AdminConfig } from './config.ts';
import { errorResponse, logEvent } from '../errors.ts';
import { withSecurityHeaders } from '../headers.ts';
import { noCountCookie } from './no-count.ts';
import { verifyAccessRequest, type AccessVerifyOptions } from './access.ts';
import { logRequest, requestRow, takeRule, type RequestLogBindings } from '../seclog.ts';
import {
  alertSender,
  checkAdminPlace,
  noteAdminWithoutAccess,
  type AlertSender,
} from './request-log.ts';

export { verifyAccessRequest, accessKeySet, ACCESS_JWT_HEADER } from './access.ts';
export { AdminConfigSchema, type AdminConfig } from './config.ts';
export type { AccessResult, AccessFailure, AccessVerifyOptions } from './access.ts';
export * from './items.ts';
export * from './categories.ts';
export * from './category-cover.ts';
export * from './fields.ts';
export * from './tags.ts';
export * from './category-tags.ts';
export * from './tag-guide.ts';
export * from './suggest.ts';
export * from './settings.ts';
export * from './search-engines.ts';
export * from './pages.ts';
export * from './watermark.ts';
export * from './move-report.ts';
export * from './messages.ts';
export * from './security.ts';
export * from './analytics.ts';
export {
  LICENSE_INFO,
  LICENSES,
  SITE_DEFAULT_LICENSE,
  isLicense,
  resolveLicense,
  type License,
  type LicenseInfo,
} from '../licenses.ts';
export { compareTagNames, sortByTagName, sortTagNames } from '../tag-order.ts';
export * from './item-list.ts';
export * from './browse.ts';
export * from './fix-marks.ts';
export * from './wishlist.ts';
export * from './purge.ts';
export * from './media.ts';
export * from './captions.ts';
export * from './import.ts';
export * from './review.ts';
export * from './post-queue.ts';
export * from './sheet.ts';
export * from './archive.ts';
export * from './records.ts';
export * from './isbn.ts';
export * from './grants.ts';
export * from './replies.ts';
export * from './dashboard.ts';
export * from './request-log.ts';
export * from './security-export.ts';
export { api, json, readBody, readJson, MAX_JSON_BYTES } from './http.ts';
export { DomainError, type DomainErrorCode } from './domain-error.ts';
export {
  ItemCreate,
  ItemUpdate,
  type ItemCreateInput,
  type ItemUpdateInput,
} from './validation.ts';

/**
 * Internal header carrying the verified owner email from the pipeline to the
 * app (for the audit log, SEC-13). The pipeline always overwrites it, so a
 * client-supplied value never reaches the app.
 */
export const ACTOR_HEADER = 'x-cg-actor';

/** The verified actor for an admin request (set by the pipeline). */
export function actorOf(request: Request): string {
  const actor = request.headers.get(ACTOR_HEADER);
  if (!actor) throw new Error('actorOf: request did not pass the admin pipeline');
  return actor;
}

/** Custom header that admin client code sends on every state-changing request. */
export const CSRF_HEADER = 'x-cg-request';
export const CSRF_HEADER_VALUE = '1';

const SAFE_METHODS = new Set(['GET', 'HEAD']);
const ALLOWED_METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']);

export type FetchHandler<Env> = (
  request: Request,
  env: Env,
  ctx: ExecutionContext,
) => Promise<Response>;

export interface AdminPipelineOptions<Env = unknown> {
  /** Test seam: override JWT key resolution. Production uses the team JWKS. */
  keys?: AccessVerifyOptions['keys'];
  /**
   * The security log's every-request tier (D-98, M7 step 2), and with it
   * detection (a): admin use from a new place, or a request without a valid
   * Access token. Left out (or without its bindings), nothing is logged.
   */
  requestLog?: (env: Env) => RequestLogBindings | undefined;
  /** The owner's alert emails. Left out: built from the config and `env.EMAIL`. */
  alert?: (env: Env, config: AdminConfig) => AlertSender;
}

/** SEC-04: state-changing requests must be same-origin and carry the custom header. */
export function checkCsrf(request: Request, adminOrigin: string): boolean {
  if (request.headers.get('origin') !== adminOrigin) return false;
  const site = request.headers.get('sec-fetch-site');
  if (site !== null && site !== 'same-origin') return false;
  return request.headers.get(CSRF_HEADER) === CSRF_HEADER_VALUE;
}

export function createAdminPipeline<Env extends object>(
  app: FetchHandler<Env>,
  options: AdminPipelineOptions<Env> = {},
): FetchHandler<Env> {
  return async (request, env, ctx) => {
    const now = new Date();
    const bindings = options.requestLog?.(env);
    /** Every answer passes through here, so every request is logged. */
    const finish = (response: Response, rule = '', identity = ''): Response => {
      if (bindings) {
        ctx.waitUntil(
          logRequest(
            bindings,
            request,
            { worker: 'admin', status: response.status, rule, identity },
            now,
          ),
        );
      }
      return response;
    };
    const alertFor = (config: AdminConfig): AlertSender =>
      options.alert
        ? options.alert(env, config)
        : alertSender((env as { EMAIL?: { send(m: unknown): Promise<unknown> } }).EMAIL, config);
    let config: AdminConfig;
    try {
      config = loadConfig(AdminConfigSchema, env);
    } catch (err) {
      const fields = err instanceof ConfigError ? err.fields.join(',') : 'unknown';
      logEvent('error', 'config_invalid', { worker: 'admin', fields });
      // Environment unknown: use the strictest (non-local) header set.
      return finish(
        withSecurityHeaders(errorResponse(500), { host: 'admin', environment: 'production' }),
        'config',
      );
    }
    const headerOpts = { host: 'admin', environment: config.ENVIRONMENT } as const;
    const deny = (status: 403 | 405, reason: string, identity = ''): Response => {
      logEvent('warn', 'admin_request_denied', { reason, method: request.method });
      return finish(withSecurityHeaders(errorResponse(status), headerOpts), reason, identity);
    };

    const auth = await verifyAccessRequest(request, {
      teamDomain: config.ACCESS_TEAM_DOMAIN,
      audience: config.ACCESS_AUD,
      adminEmail: config.ADMIN_EMAIL,
      ...(options.keys ? { keys: options.keys } : {}),
    });
    if (!auth.ok) {
      const rule = `access_${auth.reason}`;
      if (bindings) {
        // Detection (a): Access should have stopped this before the Worker.
        const row = requestRow(request, { worker: 'admin', status: 403, rule }, now);
        ctx.waitUntil(
          noteAdminWithoutAccess(bindings.db, row, alertFor(config), now).catch(() =>
            logEvent('warn', 'detection_failed', { detection: 'admin_no_access' }),
          ),
        );
      }
      return deny(403, rule);
    }

    if (!ALLOWED_METHODS.has(request.method)) return deny(405, 'method', auth.email);
    if (!SAFE_METHODS.has(request.method) && !checkCsrf(request, config.ADMIN_ORIGIN)) {
      return deny(403, 'csrf', auth.email);
    }

    // Pass the verified identity on; never trust a client-supplied value.
    const forwarded = new Request(request);
    forwarded.headers.set(ACTOR_HEADER, auth.email);

    let answer: Response;
    let rule = '';
    try {
      const taken = takeRule(await app(forwarded, env, ctx));
      rule = taken.rule;
      answer = withSecurityHeaders(taken.response, headerOpts);
      // The one cookie this Worker sets (D-211, SEC-08), on pages only and
      // only here, past the Access check: the owner's own visits to the
      // public site aren't counted. The app's own cookies are stripped above.
      if (answer.status === 200 && /^text\/html\b/i.test(answer.headers.get('content-type') ?? ''))
        answer.headers.append('Set-Cookie', noCountCookie(config));
    } catch {
      logEvent('error', 'admin_unhandled_error', { method: request.method });
      answer = withSecurityHeaders(errorResponse(500), headerOpts);
      rule = 'error';
    }
    if (bindings) {
      // Detection (a): a new place is checked before this request is logged,
      // so the request doesn't count as having been seen already.
      const row = requestRow(
        request,
        { worker: 'admin', status: answer.status, identity: auth.email },
        now,
      );
      ctx.waitUntil(
        checkAdminPlace(bindings.db, row, alertFor(config), now)
          .catch(() => logEvent('warn', 'detection_failed', { detection: 'admin_new_place' }))
          .then(() =>
            logRequest(
              bindings,
              request,
              { worker: 'admin', status: answer.status, rule, identity: auth.email },
              now,
            ),
          ),
      );
    }
    return answer;
  };
}
