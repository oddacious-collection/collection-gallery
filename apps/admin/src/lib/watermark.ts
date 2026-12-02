/**
 * The watermark's defaults from configuration (D-100): the pen name, and the
 * site's real domain for {domain} (SITE_DOMAIN; else the public host).
 */
import { env } from 'cloudflare:workers';
import type { WatermarkDefaults } from '@cg/core/admin';

export function watermarkDefaults(): WatermarkDefaults {
  return {
    ownerName: env.OWNER_NAME,
    domain: env.SITE_DOMAIN || new URL(env.PUBLIC_ORIGIN).host,
  };
}
