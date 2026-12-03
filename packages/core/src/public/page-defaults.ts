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
- **Counting, not tracking.** The site counts how it's used, as daily totals with nothing about who (below).
- **No accounts.** You can't sign up, and nothing you do here is tied to you.
- **Your IP address isn't stored** by this site, except when you use the contact form or are blocked for using a feature very quickly (below).

## Hosting

The site runs on Cloudflare, which carries every request to it. Cloudflare processes technical information such as IP addresses to deliver the site and protect it from attacks, under its own privacy policy. This site doesn't keep those details, except as described here and under the contact form.

To keep the site from being overloaded or misused, how often each address searches, uses **Surprise me**, likes items or sends the contact form is counted. For almost every visitor, that count is kept in memory for a few minutes and never written down. An address that searches, uses Surprise me or likes very quickly, even for a few seconds, is blocked for a while and its recent count is written down; a block is kept only until it ends, at most a day. Each time an address is blocked, the site keeps a short security note: the time, the IP address and the country and network it belongs to, the browser's details (the user-agent text it sends), Cloudflare's reference for the request, and which feature it was. Only the owner can see it, it is left out of backups, and it is deleted after 12 months.

Backups of the site's own content (photos and text) are kept with Backblaze. They contain nothing about visitors except contact messages themselves and the daily totals below.

Separately, Cloudflare keeps the site's database restorable to any moment in the last 30 days. So anything this page says is deleted can still be brought back from that copy for up to 30 days afterwards, by the owner's Cloudflare account only.

## Statistics and likes

The site counts, as daily totals:

- **views**: an item stayed on your screen for a second;
- **visits**: a page was opened from outside the site, with the name of the site you came from (never the page) if your browser says;
- which features are used, such as Surprise me, the slideshow, filters and search;
- searches that found nothing (the words searched for) and addresses that don't exist, so the owner can fix or add things; these are deleted after 90 days;
- the country and region each count came from, as Cloudflare reports it. Never a city, never an address.

Views and visits are counted by a small script that is part of this site. It sends nothing that could tell you apart from anyone else, and stores nothing in your browser. Known robots aren't counted.

**Likes:** you can like each item once a day. To know you already liked it today, the site keeps a one-way code made from your connection address, the item and a secret that changes every day. The codes and the secrets are deleted after 48 hours and are never in backups; once Cloudflare's 30-day recovery copy (above) has moved past them, nobody can tell whose like was whose. What stays is how many likes each item got each day, with the country and region they came from.

## The contact form

If you send a message or a request to use a photo, the site keeps what you wrote (your name, email address and message) so the owner can read and answer it. It is deleted 180 days after the last message in the conversation, unless it becomes a record of a permission given. It is never published, shared or used for anything else, and nothing is sent to your address unless the owner replies.

If the owner replies, the email comes from the site's address, with a reply address made for that conversation. If you answer it, your answer is kept with your message in the same way, as plain text (attachments aren't kept), and the owner is told it arrived. Only answers from the address you wrote from are accepted.

To keep out spam, the contact page (and only that page) uses **Cloudflare Turnstile**, which checks that a real browser is sending the form. Cloudflare processes technical details for that check under its own privacy policy and says it doesn't use them for advertising. Turnstile sets no cookies on this site.

Also to stop spam and abuse, each time the form is sent, whether the message goes through or not, the site keeps a short security note: the time, your IP address and the country and network it belongs to, your browser's details (the user-agent text it sends), Cloudflare's reference for the request, the name and email address you typed, and what happened. It is used only to protect the form, for example to slow down someone who sends a lot of messages. Only the owner can see it, it is left out of backups, and it is deleted after 12 months.

## Do Not Track and Global Privacy Control

There's nothing to opt out of: this site doesn't track you or sell or share anything about you, whatever your browser's privacy signals say.

## Changes

If this changes, this page will say so first.`,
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
