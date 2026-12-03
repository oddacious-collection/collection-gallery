# Messages

Visitors can write to you through the **Contact** page, linked at the bottom of every public page. The page first asks **What's this about?**: _A message_, or _Using one of my photos_. It appears only when the contact form is switched on in [Settings](settings.md) and set up.

## Requests to use a photo

Every photo has an **Ask to use this photo** link: under the photos on the item's page (it follows the photo showing) and on the full-size view. It opens the form with that item's photos as small pictures to tick, the one they were looking at already ticked. Someone who comes to the Contact page directly can paste a link to the photo instead.

A request tells you which item, which photos (by number, as on the item's page), what they'd use them for, where, and how they'd credit you. Only photos that are public can be asked about.

## Granting permission

When you say yes to a photo request, record it so you can always show who may use what. On the request in **Messages**, choose **Grant permission**: the form starts with their name and address, the item, the photos they asked about, what for, where, and the credit line. Change anything, add your **terms** (for example: non-commercial only, credit as given, no edits beyond cropping) and private **notes**, and choose **Record the grant**. Nothing is sent to them: tell them yourself.

You can also record a grant from an item (**Record a grant** under _Permission grants_ in the item's editor) or on its own from **Grants**, for permission you gave some other way.

- **Grants** in the menu lists every grant, newest first; search finds a name, address, item, use, credit, terms or the reason it was withdrawn. Each item's editor lists its own grants.
- A grant keeps the item's title and the photo numbers as they were, so it still reads after the item or a photo is deleted.
- A grant is never deleted. If someone breaks the terms, **Withdraw** it with the date and a note; it stays in the log, marked withdrawn, with their details. **Undo withdrawal** puts it back.
- The request a grant was made from is kept with it, so it isn't deleted after 180 days and can't be deleted by hand. One request makes at most one grant.

## Where messages go

- You get an **email** for each message: the visitor's name and address, whether it's a message or a photo request, and what they wrote. For a photo request it lists the item, the photo numbers, and a link to each photo on the site. Links the _visitor_ typed are shown as text (like "hxxps://example[.]com") so nothing they wrote is clickable by accident.
- Every message is also kept in the admin under **Messages**, newest first, exactly as typed, with small pictures of any photos asked about. **Delete** removes one; all are deleted automatically after 180 days, except a request you granted.

Replying to the email goes to the visitor, and shows them your email address. Replying from the admin, from the site's own address, is coming.

## Spam

The form is built so spam has little to gain and can't do much:

- Nothing is ever sent to the address a visitor types, so the form can't be used to send mail to anyone else.
- A spam check from Cloudflare (Turnstile) runs on the contact page only, usually without the visitor noticing. A hidden field catches simple bots, and forms sent too quickly are refused.
- Each visitor can send only a couple of messages a minute, and after their second message in a day each further one has to wait twice as long as the one before (1 minute, 2, 4 … up to a day). One busy visitor never slows anyone else down. [Security](security.md) shows who is being slowed down, and lets you lift it.
- You get an email for at most 30 messages a day. After that you get one email saying so, and any more are still kept in Messages, just without an email.
