/** POST /api/tag-guide/remove {name} — remove a tag guide entry (the tag itself is untouched). */
import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { z } from 'zod';
import { actorOf, api, json, readJson, removeTagGuideEntry } from '@cg/core/admin';

const Body = z.strictObject({ name: z.string().min(1).max(100) });

export const POST: APIRoute = ({ request }) =>
  api(async () => {
    const { name } = Body.parse(await readJson(request));
    await removeTagGuideEntry(env.DB, name, actorOf(request));
    return json({ ok: true });
  });
