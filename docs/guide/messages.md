# Messages

Visitors can write to you through the **Contact** page, linked at the bottom of every public page, and through **Request to use this photo** under each item's photos. Both appear only when the contact form is switched on in [Settings](settings.md) and set up.

## Where messages go

- You get an **email** for each message: the visitor's name and address, the photo they're asking about, and what they wrote. Links in it are shown as text (like "hxxps://example[.]com") so nothing in it is clickable by accident.
- Every message is also kept in the admin under **Messages**, newest first, exactly as typed. **Delete** removes one; all are deleted automatically after 180 days.

Replying to the email goes to the visitor, and shows them your email address. Replying from the admin, from the site's own address, is coming.

## Spam

The form is built so spam has little to gain and can't do much:

- Nothing is ever sent to the address a visitor types, so the form can't be used to send mail to anyone else.
- A spam check from Cloudflare (Turnstile) runs on the contact page only, usually without the visitor noticing. A hidden field catches simple bots, and forms sent too quickly are refused.
- Each visitor can send only a couple of messages a minute. You get an email for at most 30 messages a day; any more are kept in Messages without an email, up to 100 a day.
