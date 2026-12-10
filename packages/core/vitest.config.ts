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
      // D-177: on the owner's PC, with several sessions building at once,
      // slow-but-correct tests ran past Vitest's 5-second default and failed,
      // so lanes waited for CI to learn their unit tests passed. Locally a
      // test gets 30 seconds; CI keeps the 5-second default, so a test that
      // has really become slow still fails there.
      testTimeout: process.env['CI'] ? 5_000 : 30_000,
      hookTimeout: process.env['CI'] ? 10_000 : 60_000,
    },
  };
});
