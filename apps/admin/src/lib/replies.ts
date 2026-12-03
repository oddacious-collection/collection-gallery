/** Replies from the site (D-96): the sending setup, or null when it's off. */
import { env } from 'cloudflare:workers';
import { getSettings, type ReplyConfig } from '@cg/core/admin';

export async function replyConfig(): Promise<ReplyConfig | null> {
  if (!env.REPLY_FROM || !env.REPLY_ADDRESS) return null;
  const s = await getSettings(env.DB, { ownerName: env.OWNER_NAME });
  return { from: env.REPLY_FROM, replyAddress: env.REPLY_ADDRESS, siteName: s.siteName };
}
