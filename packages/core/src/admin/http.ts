/**
 * Helpers for the admin JSON API (SEC-05, SEC-12).
 *
 * - Request bodies must be JSON and are size-capped before parsing.
 * - Expected failures (DomainError, Zod validation) become clear 4xx JSON
 *   responses the admin UI can show. Field paths and Zod messages are safe to
 *   return; nothing internal is.
 * - Anything else is rethrown so the pipeline answers with a generic 500.
 */
import { z } from 'zod';
import { DomainError, type DomainErrorCode } from './domain-error.ts';

export const MAX_JSON_BYTES = 64 * 1024;

const STATUS: Record<DomainErrorCode, number> = {
  not_found: 404,
  invalid: 400,
  slug_taken: 409,
  cannot_publish: 409,
  conflict: 409,
};

export function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

/**
 * A request's body, at most `maxBytes`. A declared length over the limit is
 * refused before anything is read, and the body is counted as it arrives, so
 * a body without a declared length (chunked) is stopped as soon as it goes
 * over, never read whole first.
 */
export async function readBody(
  request: Request,
  maxBytes: number,
  reason = 'too_large',
): Promise<Uint8Array> {
  const declared = request.headers.get('content-length');
  if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > maxBytes)) {
    throw new DomainError('invalid', { reason });
  }
  if (!request.body) return new Uint8Array(0);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new DomainError('invalid', { reason });
    }
    chunks.push(value);
  }
  if (chunks.length === 1 && chunks[0]) return chunks[0];
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}

const utf8 = new TextDecoder('utf-8');

export async function readJson(request: Request, maxBytes = MAX_JSON_BYTES): Promise<unknown> {
  const type = request.headers.get('content-type') ?? '';
  if (!/^application\/json\b/i.test(type)) {
    throw new DomainError('invalid', { reason: 'content_type' });
  }
  const text = utf8.decode(await readBody(request, maxBytes));
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new DomainError('invalid', { reason: 'json' });
  }
}

// Zod's own wording ("Too small: expected string to have >=1 characters"),
// as opposed to a message a schema wrote itself, which is kept as it is.
const ZOD_WORDING = /^(Too small|Too big|Invalid (input|option|string|email|url)|Unrecognized key)/;

/**
 * A Zod issue as the fix, in plain words (D-NEW-F-1): the admin shows it
 * under the field the issue's path names. Messages a schema wrote itself are
 * kept; only Zod's own wording is replaced.
 */
export function plainIssue(issue: z.core.$ZodIssue): string {
  if (!ZOD_WORDING.test(issue.message)) return issue.message;
  switch (issue.code) {
    case 'too_small': {
      const n = Number(issue.minimum);
      if (issue.origin === 'string') {
        return n <= 1 ? 'fill this in' : `use at least ${n} characters`;
      }
      if (issue.origin === 'array' || issue.origin === 'set') {
        return n <= 1 ? 'choose at least one' : `choose at least ${n}`;
      }
      return `use ${n} or more`;
    }
    case 'too_big': {
      const n = Number(issue.maximum);
      if (issue.origin === 'string') return `use at most ${n} characters`;
      if (issue.origin === 'array' || issue.origin === 'set') return `choose at most ${n}`;
      return `use ${n} or less`;
    }
    case 'invalid_type':
      if (/received undefined$/.test(issue.message)) return 'fill this in';
      if (issue.expected === 'int') return 'use a whole number';
      if (issue.expected === 'number') return 'enter a number';
      return "this isn't the kind of value expected here";
    case 'invalid_format':
      if (issue.format === 'email') return 'enter an email address, like name@example.com';
      if (issue.format === 'url') return 'enter a whole web address, starting with https://';
      return "this isn't in the form this box needs";
    case 'invalid_value':
      return 'choose one of the offered options';
    case 'unrecognized_keys':
      return 'the page sent something the server doesn’t know; reload the page and try again';
    default:
      return issue.message;
  }
}

/** Runs an API handler, turning expected failures into JSON 4xx responses. */
export async function api(handler: () => Promise<Response>): Promise<Response> {
  try {
    return await handler();
  } catch (err) {
    if (err instanceof DomainError) {
      return json({ error: err.code, ...err.details }, STATUS[err.code]);
    }
    if (err instanceof z.ZodError) {
      return json(
        {
          error: 'invalid',
          issues: err.issues.map((i) => ({ path: i.path.join('.'), message: plainIssue(i) })),
        },
        400,
      );
    }
    throw err;
  }
}
