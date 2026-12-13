import type { D1Migration } from 'cloudflare:test';

declare global {
  namespace Cloudflare {
    interface Env {
      DB: D1Database;
      MEDIA_PUBLIC: R2Bucket;
      MEDIA_PRIVATE: R2Bucket;
      TEST_MIGRATIONS: D1Migration[];
      SECLOG: D1Database;
      TEST_SECLOG_MIGRATIONS: D1Migration[];
      // The public app's settings helpers (apps/public/src/lib/site.ts, tested
      // in public-site-memory.test.ts) are typed against these. Not set in
      // tests: the helpers then see undefined, as an unconfigured site would.
      OWNER_NAME: string;
      PUBLIC_ORIGIN: string;
      TURNSTILE_SITE_KEY: string;
      TURNSTILE_SECRET: string;
      CONTACT_TO: string;
      CONTACT_FROM: string;
    }
  }
}
