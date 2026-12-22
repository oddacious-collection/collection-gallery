import { applyD1Migrations, type D1Migration } from 'cloudflare:test';
import { env } from 'cloudflare:workers';

/**
 * All migrations as one, so the database is saved to disk once, not once per
 * migration. Every test file runs this, and each save waits for the disk
 * (about 45 ms on the owner's PC, D-215). `d1_migrations` still lists every
 * name in order, as a real database's does: the merged one carries the last.
 */
function asOne(migrations: D1Migration[]): D1Migration[] {
  const names = migrations.map((m) => m.name);
  const last = names.pop();
  if (last === undefined) return [];
  return [
    {
      name: last,
      queries: [
        ...migrations.flatMap((m) => m.queries),
        ...names.map((n) => `INSERT INTO d1_migrations (name) VALUES ('${n}')`),
      ],
    },
  ];
}

await Promise.all([
  applyD1Migrations(env.DB, asOne(env.TEST_MIGRATIONS)),
  applyD1Migrations(env.SECLOG, asOne(env.TEST_SECLOG_MIGRATIONS)),
]);
