/** Shared helpers for admin data access: batched writes and audit entries (SEC-13). */
import type { BatchItem } from 'drizzle-orm/batch';
import type { DrizzleD1Database } from 'drizzle-orm/d1';
import { auditLog } from '../db/schema.ts';
import { ulid } from '../ids.ts';

export type Db = DrizzleD1Database;
export type Op = BatchItem<'sqlite'>;

/**
 * D1 allows at most 100 bound parameters in one SQL statement ("too many SQL
 * variables"). On 2026-12-01 the admin item list (100 items, plus 3 more
 * values) failed on staging. Lists used in `IN (...)` are split into slices
 * of this size, which leaves room for the statement's other values.
 */
export const MAX_IN_LIST = 90;

/** `list` in slices of at most `size` (for `IN (...)` lists; see MAX_IN_LIST). */
export function slices<T>(list: readonly T[], size = MAX_IN_LIST): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

/** Runs the operations as one D1 batch (a single transaction). */
export async function run(db: Db, ops: Op[]): Promise<void> {
  const [first, ...rest] = ops;
  if (!first) return;
  await db.batch([first, ...rest]);
}

/** An audit-log insert for one admin mutation. */
export function audit(
  db: Db,
  targetType:
    | 'item'
    | 'category'
    | 'media'
    | 'settings'
    | 'hashtag_rule'
    | 'archive'
    | 'field'
    | 'tag'
    | 'grant',
  actor: string,
  action: string,
  targetId: string,
  details: Record<string, unknown>,
  at: string,
): Op {
  return db.insert(auditLog).values({
    id: ulid(),
    at,
    actorEmail: actor,
    action,
    targetType,
    targetId,
    details: JSON.stringify(details),
  });
}
