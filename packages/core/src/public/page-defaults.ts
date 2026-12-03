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

For commercial use, or anything the licence doesn't cover, please [ask first](/contact?about=photo). I may say no, and a yes for one use isn't a yes for others. Don't imply that I endorse you or your use.

## Removing my name

Under Creative Commons 4.0 licences, I can ask for my name to be removed from an adaptation of my photo. If I ask, please do so where reasonably possible.`,
  },
  privacy: {
    title: 'Privacy',
    body: `This is a personal, non-commercial site. It collects as little as possible about you.

**No cookies, no tracking, no ads.** The site sets no cookies, stores nothing in your browser, and loads nothing from other companies, except a spam check on the contact page. Nothing about you is sold or shared.

## What's kept, and for how long

- **Usage counts:** daily totals of views, visits, likes and searches, with the country and region they came from and the site that linked here. Nothing that identifies you. Searches that found nothing and broken links are kept for 90 days.
- **Likes:** to stop repeat likes, a scrambled code made from your connection is kept for up to 2 days.
- **Security records:** if you use the contact form, or are blocked for using the site too fast, the site records your IP address, browser and network, and what happened. Only I see these. They're used only to protect the site and deleted after 12 months.
- **Messages:** if you write to me, your name, email address and message are kept so I can answer. They're deleted 180 days after the conversation ends, unless they record permission to use a photo.

Backups of the site, which include messages, are kept for up to 12 months.

## Who else handles it

The site runs on Cloudflare, which handles every request, including your IP address, to deliver and protect the site. Backups are stored with Backblaze. The contact page uses Cloudflare Turnstile to check for spam. Each follows its own privacy policy.

## Do Not Track

There's nothing to opt out of: the site doesn't track you, whatever your browser's privacy settings say.

## Questions and changes

Questions: use the [contact form](/contact). If this policy changes, this page will say so.

Last updated: 3 December 2026.`,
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
