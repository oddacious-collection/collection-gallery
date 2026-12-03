/**
 * POST /api/messages/:id/replies {body} — send the owner's reply from the
 * site's address and keep a copy (D-96). Only when the owner presses Send.
 */
import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { DomainError, actorOf, api, json, readJson, sendReply } from '@cg/core/admin';
import { replyConfig } from '../../../../lib/replies.ts';

export const POST: APIRoute = ({ request, params }) =>
  api(async () => {
    const config = await replyConfig();
    if (!config) throw new DomainError('conflict', { reasons: ['replies_off'] });
    const sent = await sendReply(
      env.DB,
      env.EMAIL,
      config,
      String(params['id']),
      await readJson(request),
      actorOf(request),
    );
    return json(sent, 201);
  });
