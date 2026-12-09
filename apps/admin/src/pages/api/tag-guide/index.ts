/**
 * PUT /api/tag-guide {name, group, meaning} — add or change a tag guide entry
 * (the tags Suggest tags may offer, with their meanings).
 */
import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { TagGuideInput, actorOf, api, json, readJson, setTagGuideEntry } from '@cg/core/admin';

export const PUT: APIRoute = ({ request }) =>
  api(async () => {
    const input = TagGuideInput.parse(await readJson(request));
    const entry = await setTagGuideEntry(env.DB, input, actorOf(request));
    return json(entry);
  });
