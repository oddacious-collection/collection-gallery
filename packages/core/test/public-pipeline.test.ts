/** Public pipeline: headers (TST-04), no cookies (INV-3/SEC-08), read-only methods. */
import { createExecutionContext } from 'cloudflare:test';
import { describe, expect, it, vi } from 'vitest';
import { createPublicPipeline } from '../src/public/index.ts';
import { PUBLIC_ORIGIN, publicEnv } from './helpers.ts';

function run(
  app: () => Promise<Response>,
  init: RequestInit = {},
  env: Record<string, unknown> = publicEnv(),
) {
  return createPublicPipeline(app)(
    new Request(`${PUBLIC_ORIGIN}/`, init),
    env,
    createExecutionContext(),
  );
}

describe('public pipeline', () => {
  it('applies security headers', async () => {
    const res = await run(async () => new Response('hello'));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    // Public CSP has no Trusted Types requirement (admin only).
    expect(res.headers.get('content-security-policy')).not.toContain('trusted-types');
  });

  it('strips every Set-Cookie header', async () => {
    const res = await run(async () => {
      const r = new Response('x');
      r.headers.append('Set-Cookie', 'a=1');
      r.headers.append('Set-Cookie', 'b=2; Domain=example.test');
      return r;
    });
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(res.headers.getSetCookie()).toEqual([]);
  });

  it('marks staging as not indexable, but not production', async () => {
    const staging = await run(async () => new Response('x'));
    expect(staging.headers.get('x-robots-tag')).toContain('noindex');
    const prod = await run(
      async () => new Response('x'),
      {},
      publicEnv({ ENVIRONMENT: 'production' }),
    );
    expect(prod.headers.get('x-robots-tag')).toBeNull();
  });

  it.each(['POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'])('rejects %s with 405', async (method) => {
    const app = vi.fn(async () => new Response('x'));
    const res = await run(app, { method });
    expect(res.status).toBe(405);
    expect(app).not.toHaveBeenCalled();
  });

  it('fails closed on invalid configuration', async () => {
    const app = vi.fn(async () => new Response('x'));
    const res = await run(app, {}, publicEnv({ PUBLIC_ORIGIN: 'http://example.test' }));
    expect(res.status).toBe(500);
    expect(app).not.toHaveBeenCalled();
  });

  describe('www redirect (§3.1, D-126)', () => {
    const www = (url: string, init: RequestInit = {}) => {
      const app = vi.fn(async () => new Response('page'));
      const res = createPublicPipeline(app)(
        new Request(url, init),
        publicEnv({ ENVIRONMENT: 'production' }),
        createExecutionContext(),
      );
      return { app, res };
    };

    it('sends www to the same address on the public origin, with the security headers', async () => {
      const { app, res } = www('https://www.example.test/item/abc?x=1&y=2');
      const r = await res;
      expect(r.status).toBe(301);
      expect(r.headers.get('location')).toBe(`${PUBLIC_ORIGIN}/item/abc?x=1&y=2`);
      expect(r.headers.get('strict-transport-security')).toContain('max-age=63072000');
      expect(r.headers.get('content-security-policy')).toContain("default-src 'none'");
      expect(app).not.toHaveBeenCalled();
    });

    it('keeps the method for writes (308) and never leaves the site', async () => {
      const post = await www('https://www.example.test/contact', { method: 'POST' }).res;
      expect(post.status).toBe(308);
      expect(post.headers.get('location')).toBe(`${PUBLIC_ORIGIN}/contact`);
      // A path that looks like another host stays on ours.
      const sneaky = await www('https://www.example.test//evil.example/x').res;
      expect(new URL(sneaky.headers.get('location') ?? '').origin).toBe(PUBLIC_ORIGIN);
    });

    it('serves the site itself, and refuses any host it does not know (M7 review)', async () => {
      const { app, res } = www(`${PUBLIC_ORIGIN}/`);
      expect((await res).status).toBe(200);
      expect(app).toHaveBeenCalledOnce();
      for (const url of ['https://wwwexample.test/', 'https://attached-by-mistake.example/']) {
        const other = www(url);
        const answer = await other.res;
        expect(answer.status).toBe(404);
        expect(answer.headers.get('content-security-policy')).toContain("default-src 'none'");
        expect(other.app).not.toHaveBeenCalled();
      }
    });
  });

  describe('dev-server CSP relaxation', () => {
    const dev = (url: string, env: Record<string, unknown>) =>
      createPublicPipeline(async () => new Response('x'), { devServer: true })(
        new Request(url),
        env,
        createExecutionContext(),
      );
    const local = publicEnv({ ENVIRONMENT: 'local', PUBLIC_ORIGIN: 'http://localhost:4321' });

    it('applies on a loopback host in the local environment', async () => {
      const res = await dev('http://localhost:4321/', local);
      expect(res.headers.get('content-security-policy-report-only')).toContain(
        "default-src 'none'",
      );
      expect(res.headers.get('content-security-policy')).toBeNull();
    });

    it('is ignored on a deployed host, even with local config', async () => {
      const res = await dev('https://cg-public-staging.example.workers.dev/', local);
      expect(res.headers.get('content-security-policy')).toContain("default-src 'none'");
      expect(res.headers.get('content-security-policy-report-only')).toBeNull();
    });

    it('is ignored outside the local environment, even on loopback', async () => {
      const res = await dev('http://localhost:4321/', publicEnv());
      expect(res.headers.get('content-security-policy')).toContain("default-src 'none'");
      expect(res.headers.get('content-security-policy-report-only')).toBeNull();
    });
  });
});
