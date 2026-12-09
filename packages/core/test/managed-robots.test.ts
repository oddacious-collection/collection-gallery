/**
 * The smoke tests' one exception on the admin host (D-141): Cloudflare's
 * managed robots.txt may answer anonymously; nothing else may.
 */
import { describe, expect, it } from 'vitest';
import { isCloudflareManagedRobots } from '../../../scripts/lib/managed-robots.ts';

// Shortened from the admin host's real answer (2026-12-09): the preamble,
// the managed block's markers and a few of its rules, as Cloudflare writes them.
const MANAGED = `# As a condition of accessing this website, you agree to abide by the following
# content signals:

# ai-train: training or fine-tuning AI models.

# BEGIN Cloudflare Managed content


User-agent: *
Content-Signal: search=yes,ai-train=no,use=reference
Allow: /

# Training crawlers
User-agent: Amazonbot
Disallow: /

User-agent: AwarioSmartBot
User-agent: AwarioRssBot
Disallow: /

User-agent: Google-Extended
Disallow: /

# END Cloudflare Managed Content


`;
const TEXT = 'text/plain; charset=utf-8';
// What apps/admin/src/pages/robots.txt.ts serves.
const ADMIN_APP = 'User-agent: *\nDisallow: /\n';

describe('isCloudflareManagedRobots', () => {
  it("accepts Cloudflare's managed file", () => {
    expect(isCloudflareManagedRobots(200, TEXT, MANAGED)).toBe(true);
    expect(isCloudflareManagedRobots(200, TEXT, MANAGED.replace(/\n/g, '\r\n'))).toBe(true);
  });

  it("refuses the admin app's own robots.txt (the Worker was reached)", () => {
    expect(isCloudflareManagedRobots(200, TEXT, ADMIN_APP)).toBe(false);
    expect(isCloudflareManagedRobots(200, TEXT, MANAGED + ADMIN_APP)).toBe(false);
    expect(isCloudflareManagedRobots(200, TEXT, ADMIN_APP + MANAGED)).toBe(false);
  });

  it('refuses anything that could carry a path or site data', () => {
    const inside = (extra: string) =>
      MANAGED.replace('# END Cloudflare', `${extra}\n# END Cloudflare`);
    expect(isCloudflareManagedRobots(200, TEXT, inside('Disallow: /items/secret'))).toBe(false);
    expect(isCloudflareManagedRobots(200, TEXT, inside('Allow: /api/'))).toBe(false);
    expect(
      isCloudflareManagedRobots(200, TEXT, inside('Sitemap: https://admin.example/s.xml')),
    ).toBe(false);
    expect(isCloudflareManagedRobots(200, TEXT, inside('Something else'))).toBe(false);
    expect(isCloudflareManagedRobots(200, TEXT, inside('User-agent: <script>'))).toBe(false);
  });

  it('refuses a broken or missing managed block', () => {
    expect(isCloudflareManagedRobots(200, TEXT, MANAGED.replace(/# END.*\n/, ''))).toBe(false);
    expect(isCloudflareManagedRobots(200, TEXT, MANAGED.replace(/# BEGIN.*\n/, ''))).toBe(false);
    expect(
      isCloudflareManagedRobots(200, TEXT, MANAGED + '# BEGIN Cloudflare Managed content\n'),
    ).toBe(false);
    const empty = '# BEGIN Cloudflare Managed content\n# END Cloudflare Managed Content\n';
    expect(isCloudflareManagedRobots(200, TEXT, empty)).toBe(false);
    expect(isCloudflareManagedRobots(200, TEXT, '')).toBe(false);
  });

  it('refuses other answers', () => {
    expect(isCloudflareManagedRobots(302, TEXT, MANAGED)).toBe(false);
    expect(isCloudflareManagedRobots(200, 'text/html', MANAGED)).toBe(false);
    expect(isCloudflareManagedRobots(200, null, MANAGED)).toBe(false);
  });
});
