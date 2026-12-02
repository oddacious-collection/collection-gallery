/**
 * The site's own pages (PUB-12): About, Using my photos (RGT-05) and Privacy
 * (PRV-05). Until the owner edits one in the admin, it shows the default
 * text below, with {owner} (the pen name), {domain} (the site's address),
 * {license} and {licenseUrl} (the default licence) filled in. Restricted
 * Markdown, like item descriptions.
 *
 * The Privacy default describes only what the site does today. Statistics
 * (M6) and the contact form (M5 step 8) each add a section when they arrive.
 * It is a starting point for the owner, not legal advice.
 */

export const PAGE_SLUGS = ['about', 'using-photos', 'privacy'] as const;
export type PageSlug = (typeof PAGE_SLUGS)[number];

export interface PageDefault {
  title: string;
  body: string;
}

export const PAGE_DEFAULTS: Readonly<Record<PageSlug, PageDefault>> = {
  about: {
    title: 'About',
    body: `This is {owner}'s collection of collections: things gathered over the years, photographed and written up one by one.

Browse the [collections](/collections), look through [everything](/items), or let the site pick something with **Surprise me**.`,
  },
  'using-photos': {
    title: 'Using my photos',
    body: `## Free for non-commercial use

Unless an item says otherwise, the photos on this site are licensed under [{license}]({licenseUrl}). You may use them for non-commercial purposes, as long as you give credit like this:

**Photo: {owner} / {domain}**

Please link back to the item's page where you can.

## Some photos have a different licence

Each item shows its licence under its photos. Some items, such as books, show other people's artwork, so their photos are marked **All rights reserved**: please don't reuse those.

## Commercial or other use

For commercial use, or anything the licence doesn't cover, please ask first. I may say no, and a yes for one use isn't a yes for others. Don't imply that I endorse you or your use.

## Removing my name

Under Creative Commons 4.0 licences, I can ask for my name to be removed from an adaptation of my photo. If I ask, please do so where reasonably possible.`,
  },
  privacy: {
    title: 'Privacy',
    body: `This is a personal, non-commercial website. It's built to collect as little as possible about you.

## What this site collects

- **No cookies.** The site sets none, and stores nothing in your browser.
- **No tracking and no advertising.** There are no analytics services, social-media buttons, fonts or scripts from other companies.
- **No accounts.** You can't sign up, and nothing you do here is tied to you.
- **Your IP address is never stored** by this site.

## Hosting

The site runs on Cloudflare, which carries every request to it. Cloudflare processes technical information such as IP addresses to deliver the site and protect it from attacks, under its own privacy policy. This site doesn't receive or keep those details.

Backups of the site's own content (photos and text) are kept with Backblaze. They contain nothing about visitors.

## Do Not Track and Global Privacy Control

There's nothing to opt out of: this site doesn't track you or sell or share anything about you, whatever your browser's privacy signals say.

## Changes

If this changes, for example if the site starts counting visits, this page will say so first.`,
  },
};

/**
 * Using my photos when the site default is All rights reserved: no free
 * licence to describe, so the default says to ask.
 */
export const USING_PHOTOS_ALL_RIGHTS_RESERVED: PageDefault = {
  title: 'Using my photos',
  body: `## Please ask first

The photos on this site are © {owner}, all rights reserved, unless an item says otherwise (each item shows its licence under its photos). If you'd like to use one, please ask first, and say where and how. I may say no, and a yes for one use isn't a yes for others. Don't imply that I endorse you or your use.

When a photo is shared with permission, please credit it like this:

**Photo: {owner} / {domain}**`,
};

/** Fill in the tokens. */
export function fillPageTokens(
  text: string,
  values: { owner: string; domain: string; license: string; licenseUrl: string },
): string {
  return text
    .replaceAll('{owner}', values.owner)
    .replaceAll('{domain}', values.domain)
    .replaceAll('{license}', values.license)
    .replaceAll('{licenseUrl}', values.licenseUrl);
}
