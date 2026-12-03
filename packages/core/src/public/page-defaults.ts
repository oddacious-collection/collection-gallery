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
    body: `This is a personal, non-commercial website. It's built to collect as little as possible about you.

## What this site collects

- **No cookies.** The site sets none, and stores nothing in your browser.
- **No tracking and no advertising.** There are no analytics services, social-media buttons, fonts or scripts from other companies.
- **No accounts.** You can't sign up, and nothing you do here is tied to you.
- **Your IP address isn't stored** by this site, except when you use the contact form or are blocked for very heavy use (below).

## Hosting

The site runs on Cloudflare, which carries every request to it. Cloudflare processes technical information such as IP addresses to deliver the site and protect it from attacks, under its own privacy policy. This site doesn't keep those details, except as described here and under the contact form.

To keep the site from being overloaded or misused, how often each address searches, uses **Surprise me** or sends the contact form is counted. For almost every visitor, that count is kept in memory for a few minutes and never written down. An address that searches or uses Surprise me very heavily has its recent count written down for up to an hour, and an address that keeps going is blocked for a while; a block is kept only until it ends, at most a day. Each time an address is blocked, the site keeps a short security note: the time, the IP address and the country and network it belongs to, the browser's name, and which feature it was. Only the owner can see it, it is left out of backups, and it is deleted after 12 months.

Backups of the site's own content (photos and text) are kept with Backblaze. They contain nothing about visitors except contact messages themselves.

## The contact form

If you send a message or a request to use a photo, the site keeps what you wrote (your name, email address and message) so the owner can read and answer it. It is deleted after 180 days, unless it becomes a record of a permission given. It is never published, shared or used for anything else, and nothing is sent to your address unless the owner replies.

To keep out spam, the contact page (and only that page) uses **Cloudflare Turnstile**, which checks that a real browser is sending the form. Cloudflare processes technical details for that check under its own privacy policy and says it doesn't use them for advertising. Turnstile sets no cookies on this site.

Also to stop spam and abuse, each time the form is sent, whether the message goes through or not, the site keeps a short security note: the time, your IP address and the country and network it belongs to, your browser's name, the name and email address you typed, and what happened. It is used only to protect the form, for example to slow down someone who sends a lot of messages. Only the owner can see it, it is left out of backups, and it is deleted after 12 months.

## Do Not Track and Global Privacy Control

There's nothing to opt out of: this site doesn't track you or sell or share anything about you, whatever your browser's privacy signals say.

## Changes

If this changes, for example if the site starts counting visits, this page will say so first.`,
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
