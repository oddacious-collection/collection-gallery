// @ts-check
import cloudflare from '@astrojs/cloudflare';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'astro/config';
import { thirdPartyNotices } from '../../scripts/lib/third-party-notices.ts';

// `astro dev` uses wrangler.dev.jsonc (see the comment there); everything else,
// including builds, uses wrangler.jsonc.
const isDevServer = process.argv.slice(2).includes('dev');

export default defineConfig({
  // D-123: the build writes third-party-notices.txt from what it ships.
  integrations: [
    thirdPartyNotices({
      site: 'the admin',
      mode: 'notices',
      root: fileURLToPath(new URL('../../', import.meta.url)),
    }),
  ],
  output: 'server',
  adapter: cloudflare({
    imageService: 'passthrough',
    ...(isDevServer ? { configPath: './wrangler.dev.jsonc' } : {}),
    // Both Workers share one local D1 state directory.
    persistState: { path: '../../.wrangler/state' },
  }),
  // No Astro sessions; the only admin cookie is Cloudflare Access's (SEC-08).
  session: false,
  security: { checkOrigin: true },
  build: { inlineStylesheets: 'never' },
  vite: {
    build: { assetsInlineLimit: 0 },
    // The WebP encoder finds its .wasm file next to its own module; Vite's
    // dependency pre-bundling would move the module away from it (dev only).
    optimizeDeps: { exclude: ['@jsquash/webp'] },
  },
  devToolbar: { enabled: false },
  prefetch: false,
});
