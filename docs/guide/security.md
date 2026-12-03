# Security

**Security** in the menu shows who the site's limits are slowing down, and what happened on the contact form. It's for spotting and stopping abuse.

The site limits four things, each one per visitor: the **contact form**, **search**, **Surprise me** and **likes**. A visitor is one connection address (for newer IPv6 addresses, the whole household's network). One visitor being limited never slows anyone else, and being limited on one thing never stops the others: someone blocked from Surprise me can still search, like and browse.

Visitors are never told how long they're limited for or why: every limit just says "Please try again later". The details are only here.

## Limited right now

At the top: everyone limited at the moment, one line per limit, with:

- **who**: their connection's address (IP), the country and network it's from, and for the contact form the name and email they typed;
- **which limit**: contact form, search, Surprise me or likes;
- **until when** the limit lasts;
- **why**, in plain words.

**Contact form.** Either they've sent several messages today (each one after the second has to wait twice as long as the one before: 1 minute, 2, 4 … up to a day), or they tried more than twice in a minute.

**Search, Surprise me and likes** have three levels, each longer than the last. Every try counts, even tries made while blocked, so someone who keeps going climbs to the next level:

- **Surprise me**: more than 10 in 10 seconds blocks for 15 seconds; more than 60 in 2 minutes, 10 minutes; more than 600 in an hour, a day.
- **Search** (each page of results counts): more than 10 in 10 seconds blocks for 30 seconds; more than 60 in 5 minutes, 15 minutes; more than 300 in an hour, a day.
- **Likes**: more than 10 in 10 seconds blocks for a minute; more than 60 in 10 minutes, an hour; more than 200 in an hour, a day.

A person browsing normally stays far below all of these. Level 1 blocks are noted at most once a minute per visitor, so a short repeat block may not show here; every longer one does.

**Lift limit** ends a limit straight away, for example for a real person who got carried away, or a shared office or phone network. Their count for that limit starts again from zero, and the page records that you lifted it. A contact form "more than twice in a minute" limit can't be lifted here; it ends by itself within the minute.

## Events

Below that: every event, newest first: contact form messages (sent or not) and the start of every limit. Each line says which limit, what happened and, for limits, until when:

- **Asked to wait**: the contact form is slowing them down (see above).
- **Too many at once**: more than two contact tries in a minute (noted at most once a minute per visitor).
- **Robot check failed**: Cloudflare's check thought it wasn't a real browser.
- **Filled in the hidden trap field**: almost certainly a bot.
- **Sent too quickly after opening**, or **form left open too long**.
- Sent ones say whether you were emailed, or whether the email was paused (more than 30 messages that day) or failed. Either way the message is in [Messages](messages.md).
- **Blocked briefly**, **Blocked for longer** or **Blocked for a day**: a search, Surprise me or likes limit at level 1, 2 or 3.
- **Limit lifted**: you lifted it, with who did.

Simple typing mistakes on the contact form, like a missing email address, aren't recorded: the visitor just fixes them.

Choose an address to see everything from that visitor.

## Privacy

This page holds visitors' IP addresses, so it stays in the admin: it never appears on the public site, it's left out of backups and the archive download, and each line is deleted after 12 months. The limits themselves remember a visitor's recent tries for at most a day (usually only in memory). The site's Privacy page tells visitors this, without the numbers.
