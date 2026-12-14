/**
 * Remembered searches for the public pages (R-14; core's search-memory.ts).
 * Every page that shows a search's results (the search page, item pages,
 * feed fragments, the slideshow, Surprise me) goes through here, so search
 * words in any address are limited the same way: a new search counts
 * against the visitor's search limit (D-105); one remembered at the edge, or
 * that this visitor ran in the last few minutes (their limiter keeps the
 * key, lib/visitor-limiter.ts), doesn't.
 */
import {
  defaultCache,
  rememberSearch,
  type ListContext,
  type RememberedSearch,
} from '@cg/core/public';
import { visitorAllowed } from './visitor-limiter.ts';
import { publicDb } from './db.ts';

export function withRememberedSearch(
  request: Request,
  locals: object,
  context: ListContext,
  options: { count?: boolean } = {},
): Promise<RememberedSearch> {
  return rememberSearch(
    publicDb(locals),
    context,
    {
      cache: defaultCache(),
      origin: new URL(request.url).origin,
      allowed: (key) => visitorAllowed(request, 'search', key),
    },
    options,
  );
}
