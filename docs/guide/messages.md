# Messages

Visitors can write to you through the **Contact** page, linked at the bottom of every public page. The page first asks **What's this about?**: _A message_, or _Using one of my photos_. It appears only when the contact form is switched on in [Settings](settings.md) and set up.

## Requests to use a photo

Every photo has an **Ask to use this photo** link: under the photos on the item's page (it follows the photo showing) and on the full-size view. It opens the form with that item's photos as small pictures to tick, the one they were looking at already ticked. Someone who comes to the Contact page directly can paste a link to the photo instead.

A request tells you which item, which photos (by number, as on the item's page), what they'd use them for, where, and how they'd credit you. Only photos that are public can be asked about.

## Where messages go

- You get an **email** for each message: the visitor's name and address, whether it's a message or a photo request, and what they wrote. For a photo request it lists the item, the photo numbers, and a link to each photo on the site. Links the _visitor_ typed are shown as text (like "hxxps://example[.]com") so nothing they wrote is clickable by accident.
- Every message is also kept in the admin under **Messages**, newest first, exactly as typed, with small pictures of any photos asked about. **Delete** removes one; all are deleted automatically after 180 days.

Replying to the email goes to the visitor, and shows them your email address. Replying from the admin, from the site's own address, is coming.

## Spam

The form is built so spam has little to gain and can't do much:

- Nothing is ever sent to the address a visitor types, so the form can't be used to send mail to anyone else.
- A spam check from Cloudflare (Turnstile) runs on the contact page only, usually without the visitor noticing. A hidden field catches simple bots, and forms sent too quickly are refused.
- Each visitor can send only a couple of messages a minute, and after their second message in a day each further one has to wait twice as long as the one before (1 minute, 2, 4 … up to a day). One busy visitor never slows anyone else down. [Security](security.md) shows who is being slowed down, and lets you lift it.
- You get an email for at most 30 messages a day. After that you get one email saying so, and any more are still kept in Messages, just without an email.
