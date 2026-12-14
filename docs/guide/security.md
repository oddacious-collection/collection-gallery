# Security

**Security** in the menu shows who the site's limits are slowing down, what happened on the contact form, what the request log's checks found, and any visitor's requests. It's for spotting and stopping abuse.

You can also download the log as a spreadsheet file, with IP addresses, for an investigation or an abuse report (see **Download CSV** below).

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

## The request log

Every request the site's code answers, on the public site and in the admin, is noted in a **request log**: when, the address and its country and network, what was asked for (the page's address without anything after "?", so search words aren't in it), the answer (found, not found, refused, and which rule refused it), the browser, the site the visitor came from, and in the admin the account you signed in with. The site's style sheets and scripts don't go through the code, so they aren't in it.

A page load is one request, but the page then fetches its photos, more of the feed as the visitor scrolls, like-button checks and small "seen this item" notes (beacons) by the dozen. On the public site these are **gathered into one line a minute per visitor**: "summary of 40 requests in about a minute (31 photos, 6 feed pages, 3 beacons), 28 different photo files; the answer shown is the worst of them". Page loads, refusals, errors and anything unusual keep a line each. (Before 13 December 2026 every photo had its own line.)

A visitor's other requests are logged one by one up to a generous number a minute (120 on the public site, 600 in the admin). Past that, one line a minute says how many more there were ("summary of …"), so a flood can't flood the log. A line near the top of this page says roughly how many requests the log holds and since when.

Two kinds of junk on the public site are summarised the same way, one line a minute per visitor, so the log stays readable:

- **Attack paths the site doesn't have**: addresses only attack tools ask for ("/wp-admin", "/.env", "/.git" and the like). The public internet sends a lot of these; a "not found" or a refusal is the site working. They show as "summary of N attack-path requests, e.g. this one", and the line's address is one of them.
- **Not-found answers past the first 10 a minute** from one visitor. The first 10 are still logged one by one, so a broken link a real visitor followed can be found; the rest show as "summary of N more not-found".

A summary's number is "at least": the last few requests of a burst are only counted when that visitor comes back, and a count is lost if Cloudflare restarts the site's code. Lines reach the log a second or two after the request, a minute's summary up to a minute later.

Choose an address anywhere on this page to see that visitor's requests (the newest 200).

## Findings

Every hour the log is checked for things worth your attention. **Nothing is blocked because of a finding**; they're for you to look at.

- **Attack path answered**: an address that only attack tools ask for ("/.env", "/.git", "/wp-admin" and the like) got a real answer instead of "not found". The site has none of these, so an answer means something is reachable that shouldn't be. Emailed **within the hour**, not left for the daily email. Open the address in a private browser window: if it shows anything, tell Claude. These lines are never summarised and never dropped, however busy the visitor.
- **Bulk downloading**: one visitor fetching 500 or more different photo or video files in an hour (the minute lines' "different photo files" added up, so a file fetched again in a later minute counts again).
- **Very heavy use**: one visitor making more requests in a minute than the log notes one by one, or 3,000 or more in an hour.
- **Site struggling (errors or busy pages)**: in the hour before the check, the public site answered 50 or more requests with an error or its "busy, please try again later" page, or turned visitors away at its per-visitor page limit. Usually a sudden crowd (a popular post somewhere). Emailed **at once**, and again each hour it goes on; the email points to the "traffic spike" runbook (in the project, docs/runbooks/traffic-spike.md): what to look at in Cloudflare and what you can switch.
- **Blocked for a day**: someone reached the third level of a search, Surprise me or likes limit.
- **Contact form near its daily ceiling**: 800 or more messages stored today (the form takes no more after 1,000).
- **Admin used from somewhere new**: you (or someone signed in as you) used the admin from a country or network not seen in the last 90 days. Emailed **at once**. Expect one the first time you use the admin, and when you travel or use a new network.
- **Admin reached without a valid sign-in**: a request reached the admin's code without Cloudflare Access letting it through. This should never happen; it would mean a setting is wrong. Emailed **at once** (at most once an hour; the rest are counted).
- **Security log downloaded**: not a check, a record. Every time someone signed in uses **Download CSV** (below), with the days and whether it was one visitor's, and where it was downloaded from. Its address on this page is the one it was downloaded from; it's in the daily email. If you see one you didn't make, treat your sign-in as compromised.

New findings are emailed to you in **one email a day** (if there are any), except "attack path answered", "site struggling" and the two admin ones, which are emailed straight away. The daily email also has one line counting the public site's errors and "busy" pages, and pages refused at the per-visitor limit, in the last 24 hours ("0" on a good day; when it isn't 0 it points to the traffic-spike runbook). It is sent on a day with no new findings too if that count isn't 0, but not on a fully quiet day. The emails go to your admin sign-in address unless a separate alert address has been set.

**No longer checked** (since 7 December 2026): "Scanning" (many not-found answers or attack paths) and "Trying hidden or missing items". Both fired on the internet's background noise and on the site's own test runs, and told you nothing: a hidden item and a missing one give the same "not found", so trying them learns nothing. Findings of these kinds made before then still show here until they're deleted after 12 months.

**Search engines' crawlers.** When Cloudflare has checked that a visitor really is a known crawler (Google's, Bing's and so on), its category shows next to the browser in the visitor's requests. A verified crawler makes no finding except "attack path answered", and never counts toward bulk downloading or very heavy use: crawlers read a lot by design. They are still limited and logged like anyone. A visitor that only _claims_ to be Googlebot is an ordinary visitor.

**Our own test runs.** Each time a new version goes live, the site's leak check reads every page once from one address, so expect about 2 findings each time (very heavy use, maybe bulk downloading). They show that the check ran; there's no secret way to hide them, on purpose, because a secret like that could be used by an attacker to hide too.

The numbers are first guesses for a quiet site and will be tuned once real visitors arrive.

## Download CSV

The **Download CSV** box near the top of the page saves the request log or the findings as a CSV file that opens in Excel, Numbers or Google Sheets. Use it when you need to look at more than this page shows, or to send evidence with an abuse report to a network's owner.

- **What:** requests or findings. One file has one of them; download twice for both.
- **Which days:** whole days in UTC, from the first day to the last, both included. Up to 31 days of requests per file (they're kept 90 days), or up to 366 days of findings (kept 12 months). Asking for more says so next to the box; download a long stretch in parts.
- **One visitor:** when you've opened a visitor's address, the box offers "Only" that address, ticked; untick it for everyone.
- **What's in it:** everything the log keeps, **including IP addresses**. The file's name and its first line say the days and that it contains IP addresses. The rows are oldest first. The last line says how it ended: "complete", or stopped at the limit of 500,000 rows (download again from the day of the last row for the rest), or "INCOMPLETE" if the database stopped answering. If the last line is none of these, the download was cut off: download it again.
- **Formulas:** visitors choose the addresses they ask for and their browser's name, so a cell that starts with = + - or @ (or a tab) gets a ' in front, so a spreadsheet shows it as text and never runs it.
- **Recorded:** each download is a finding, "Security log downloaded", made before the file is, so no file is made without a record.

**The file is yours to look after.** Once it's on your computer, the automatic deletion (90 days, 12 months) can't reach it. Keep it out of folders that sync to the cloud (OneDrive, iCloud Drive, Dropbox, Google Drive), don't email it around, and delete it when the investigation is over. If you send part of it to someone (an abuse desk), send only the rows they need.

The download only works from this page: a link to it on any other website, or typed into the address bar, is refused with a short note saying so.

## Privacy

This page holds visitors' IP addresses, so it stays in the admin: it never appears on the public site, and it's left out of backups and the archive download. The one way out is a file you choose to download (above). The events above and the findings are deleted after 12 months; the request log's lines after 90 days. The limits themselves remember a visitor's recent tries for at most a day (usually only in memory). The site's Privacy page tells visitors that their address, browser and the pages they ask for are recorded for security, without the numbers.
