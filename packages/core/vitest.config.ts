import path from 'node:path';
import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

export default defineConfig(async () => {
  const migrations = await readD1Migrations(path.join(import.meta.dirname, 'migrations'));
  const seclogMigrations = await readD1Migrations(
    path.join(import.meta.dirname, 'migrations-seclog'),
  );
  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: './test/wrangler.test.jsonc' },
        miniflare: {
          bindings: { TEST_MIGRATIONS: migrations, TEST_SECLOG_MIGRATIONS: seclogMigrations },
        },
      }),
    ],
    resolve: {
      alias: {
        // Tests build MP4 files with Mediabunny (the uploader's library). Its
        // module build probes for Node built-ins, which workerd can't load;
        // the single-file browser bundle doesn't.
        mediabunny: path.join(
          import.meta.dirname,
          '../../node_modules/mediabunny/dist/bundles/mediabunny.mjs',
        ),
      },
    },
    test: {
      include: ['test/**/*.test.ts'],
      setupFiles: ['./test/apply-migrations.ts'],
      // Locally a test gets 30 seconds (D-177); CI keeps Vitest's 5-second
      // default, so a test that has really become slow still fails there. The
      // reason isn't a busy processor (measured, D-215): on Windows each
      // database write outside a batch waits about 45 ms for the disk, and
      // about 20 test files share it. Many rows: use a batch (db-helpers.ts).
      testTimeout: process.env['CI'] ? 5_000 : 30_000,
      hookTimeout: process.env['CI'] ? 10_000 : 60_000,
    },
  };
});
