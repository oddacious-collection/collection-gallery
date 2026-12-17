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

Browse the [collections](/collections), look through [everything](/), or let the site pick something with **Surprise me**.`,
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

For commercial use, or anything the licence doesn't cover, please [ask first](/contact?about=photo). I may say no, and a yes for one use isn't a yes for others. Don't imply that I endorse you or your use.

## Removing my name

Under Creative Commons 4.0 licences, I can ask for my name to be removed from an adaptation of my photo. If I ask, please do so where reasonably possible.`,
  },
  privacy: {
    title: 'Privacy',
    body: `**What's collected:** if you use the contact form, your name, email address and message. For security, the site also records each visitor's IP address and browser details, and the pages they ask for.

**Visit statistics:** a small script from the site's host counts visits and measures how quickly pages load. It sets no cookies and stores nothing on your device.

**Cookies:** the site sets none of its own. If it is being flooded by automated traffic, its host may show some visitors a brief "checking you're not a robot" page; passing it stores a security cookie for about 30 minutes that only records that you passed. No tracking, advertising or analytics cookies, ever.

**Who it's shared with:** service providers that host the site, protect it and store backups. No one else collects information about you through this site.

**Do Not Track:** the site doesn't track you across other sites, so there's nothing for Do Not Track signals to turn off.

**Changes** are posted on this page.

Effective date: 9 December 2026.`,
  },
};

/**
 * Using my photos when the site default is All rights reserved (D-99): a
 * generous permission granted up front, which, unlike a licence, can be
 * withdrawn for a particular use (a context the owner objects to).
 */
export const USING_PHOTOS_ALL_RIGHTS_RESERVED: PageDefault = {
  title: 'Using my photos',
  body: `## Sharing is welcome

The photos on this site are © {owner}, all rights reserved, unless an item says otherwise (each item shows its licence under its photos).

You're welcome to share them without asking first, as long as:

- it isn't for commercial purposes;
- you don't alter or crop them (the watermark included);
- you credit them like this: **Photo: {owner} / {domain}**, with a link to the item's page where you can.

## What this permission doesn't cover

It doesn't cover use alongside content that promotes hatred, harassment or discrimination, or any use I find objectionable. I may withdraw this permission for any particular use at any time and ask for the photo to be removed. Please don't imply that I endorse you or your use.

## Anything else

For commercial use, or anything not covered here, please [ask first](/contact?about=photo). I may say no, and a yes for one use isn't a yes for others.`,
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
