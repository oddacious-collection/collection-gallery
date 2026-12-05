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
- Every message is also kept in the admin under **Messages**, exactly as typed, with small pictures of any photos asked about. The one with the newest activity is at the top, so a new answer brings its conversation up. The menu shows how many have something new from the visitor, like **Messages (2)**; opening Messages clears the count, and those are marked **New** there until you next open it. **Delete** removes a message and its conversation; each is deleted automatically 180 days after its last message either way, except a request you granted.

Replying to the notification email goes to the visitor and shows them your own address. To answer from the site's address instead, reply from the admin.

## Replying from the site

Open a message (**Reply**, or **Conversation** once there is one) and write in the box. Nothing goes out until you press **Send**. Your reply:

- goes from the site's address, never yours, as plain text, with the message you're answering quoted under it;
- carries a reply address made for that email alone, so when they answer, it comes back to this page (marked **They answered** in Messages), and you get a short email saying so, with a link here. Their answer is kept as plain text: attachments aren't kept (it says how many there were), and links aren't clickable.

Only the person you wrote to can answer, and only from their own address. Anything else sent to a reply address is refused, and the sender is told it didn't arrive. Each conversation takes up to about 20 answers a day and 200 in all, and each reply's address works for 90 days: after that, send a new reply and its new address works.

An answer marked **Sender not verified** (and an email whose subject starts with "Unverified:") didn't pass the checks that show it really came from the visitor's email provider. Most likely it's harmless (some small providers don't sign their mail), but it could be forged by someone who got hold of your reply. Before acting on anything it asks, such as sending a photo somewhere else, check with the visitor another way.

You don't need to do anything to end a normal conversation: it just goes quiet, and its reply addresses stop working by themselves. **Stop accepting answers**, at the bottom of a message's page, is for someone who won't stop writing: after it, anything they send to your replies bounces back to them, and you aren't told. Sending another reply, or **Accept answers again**, undoes it. If sending fails (Cloudflare's sending is still in beta), nothing is sent and your text stays in the box to try again.

Replying from the site needs a one-time setup in Cloudflare, so that answers reach the site; until it's done, a message's page says replying isn't switched on yet.

## Spam

The form is built so spam has little to gain and can't do much:

- The form never sends anything to the address a visitor types, so it can't be used to send mail to anyone else. Only your own replies, when you press Send, go to them.
- A spam check from Cloudflare (Turnstile) runs on the contact page only, usually without the visitor noticing. A hidden field catches simple bots, and forms sent too quickly are refused.
- Each visitor can send only a couple of messages a minute, and after their second message in a day each further one has to wait twice as long as the one before (1 minute, 2, 4 … up to a day). One busy visitor never slows anyone else down. [Security](security.md) shows who is being slowed down, and lets you lift it.
- You get an email for at most 30 messages a day. After that you get one email saying so, and any more are still kept in Messages, just without an email.
