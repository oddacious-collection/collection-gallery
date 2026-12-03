# Security

**Security** in the menu shows who has used the contact form and what happened. It's for spotting and stopping abuse.

## Limited right now

At the top: everyone the contact form is slowing down at the moment, with:

- **who**: their connection's address (IP), the country and network it's from, and the name and email they typed;
- **until when** they can send again;
- **why**: either they've sent several messages today (each one after the second has to wait twice as long as the one before: 1 minute, 2, 4 … up to a day), or they tried more than twice in a minute.

**Lift limit** lets someone send again straight away, for example a real person with a lot to say. Their count starts again from zero, and the page records that you lifted it. A "more than twice in a minute" limit can't be lifted here; it ends by itself within the minute.

One visitor being slowed down never slows anyone else.

## Contact attempts

Below that: every time the form was sent, newest first. Each line says whether it went through, and if not, why:

- **Asked to wait**: they're being slowed down (see above).
- **Too many at once**: more than two tries in a minute (noted at most once a minute per visitor).
- **Robot check failed**: Cloudflare's check thought it wasn't a real browser.
- **Filled in the hidden trap field**: almost certainly a bot.
- **Sent too quickly after opening**, or **form left open too long**.
- Sent ones say whether you were emailed, or whether the email was paused (more than 30 messages that day) or failed. Either way the message is in [Messages](messages.md).

Simple typing mistakes, like a missing email address, aren't recorded: the visitor just fixes them.

Choose an address to see everything from that visitor.

## Privacy

This page holds visitors' IP addresses, so it stays in the admin: it never appears on the public site, it's left out of backups and the archive download, and each line is deleted after 12 months. The site's Privacy page tells visitors this.
