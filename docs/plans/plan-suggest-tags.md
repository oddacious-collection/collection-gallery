# Plan: "Suggest tags" with AI (Train 1, lane E)

Status: **AGREED, 2026-12-06** (owner: the Notes box is never sent). **Revision 2** (same day, after reading production): the allowed list is the **tag guide**, stored by name, not every live tag. Production's 152 tags are mostly one-item keywords and the drafts have none, so "every live tag" would be the wrong list. Where this file says "live tag" for the allowed list, read "tag guide entry". The changes are spelled out under "Storage and config". Builds on the inbox entry "'Suggest tags' button, AI-based", whose owner decisions stand:

- AI is fine;
- text by default, plus an "Include photo" checkbox, off by default;
- categories are suggested too, from the existing tree only;
- nothing is applied automatically;
- no separate pass over the 424 drafts.

## Why

Typing tags is slow and invites near-duplicates. The owner will review the 424 imported drafts one by one, and a good first guess at tags and category turns each into a few clicks. Rules-based matching was rejected (it can't tell that clown shoes are Wearables, and it needs many tagged items first).

## What the owner gets

- A **Suggest tags** button by the Tags box in the **item editor** and the **review queue**, with an **Include photo** checkbox (off by default).
- After a few seconds: **tag chips** and **category chips** (the most specific category that fits, since parents are implied).
  - Clicking a chip adds it to the form, unsaved until Save, exactly like today's suggested-tag buttons (D-91).
  - Chips already on the item aren't shown.
- When it can't answer (a timeout, the daily cap, the service down): a plain message, "Suggestions aren't available right now", and the page works as before.
- **The tag guide:** a **Meaning** box per tag on the Tags page (one line, optional), filled from the guide drafted in the tag clean-up. It tells the model what each tag means, and the owner too.

## How it works

1. **The browser** sends the item's current title and description from the form (so unsaved edits count) and the checkbox, to `POST /api/items/{id}/suggest` on the admin Worker.
2. **The admin Worker:**
   - checks the input with Zod (title up to 200 characters, description up to 5,000);
   - checks the caps (below);
   - **if the photo is ticked**, reads the item's cover photo's smallest stored size from R2 itself. The browser never sends an image.
3. **The model is given:**
   - fixed instructions;
   - **the allowed list**: every live (not trashed) tag with its meaning;
   - the category tree as paths ("Science › Meteorites › Chondrites");
   - the item's text;
   - and the photo, if ticked.

   It's asked for JSON: up to 6 tag names and up to 2 category paths. **The Notes box isn't sent** (question 11: recommended).

4. **The answer is untrusted.**
   - It's checked with Zod. Each tag is kept only if it matches a live tag (ignoring case), and each category only if it matches an existing path; anything else is dropped.
   - Nothing is ever created.
   - Chips are rendered as text (never as HTML).
   - If the chosen model supports a JSON-schema answer format on Workers AI, use it. The docs read on 2026-12-06 didn't confirm it either way, so check at build. Either way the Zod check stays.
5. **Model:** one model for text and photos, to keep one thing to test. The candidates, both on Workers AI with image input:

   | Model                 | Price per million tokens (input / output) |
   | --------------------- | ----------------------------------------- |
   | Mistral Small 3.1 24B | $0.35 / $0.56                             |
   | Llama 4 Scout 17B     | $0.27 / $0.85                             |

   The builder runs both on about 20 real drafts on staging and picks the better one, then shows the owner the comparison table in the PR (optional 10-minute look).

## Caps (stop a runaway loop from costing money)

- **300 suggestions a day** per environment, counted in a one-row-per-day table in the content database.
- **20 a minute**, using a rate-limit binding (nothing stored).
- Past either cap: the plain message above.

## Money (checked against Cloudflare's docs, 2026-12-06)

- **Free:** Workers AI includes 10,000 "neurons" a day on Workers Paid (and Free); after that, $0.011 per 1,000.
- **Per suggestion:** about 2,500–3,000 input tokens (mostly the tag list) is about **100 neurons**; with a small photo, about **170**. So **60–100 suggestions a day are free**.
- **Worst case:** going through all 424 drafts with photos in one day is about 72,000 neurons, about **$0.70**. At the daily cap, every day: about $0.45 a day.
- Within INV-6. No new subscription.

## Data and privacy

- **What's sent:** the drafts' title and description, the tag and category names and meanings, and, when ticked, a small copy of the cover photo, to Workers AI.
- **What Cloudflare says** (data-usage page, read 2026-12-06): it doesn't use Workers AI content to train models and keeps no inputs or outputs after the answer, only usage metadata for billing. It's the provider that already holds all the data.
- **Nothing about visitors** is involved; the Privacy page doesn't change.
- **Record it:**
  - **§13:** a decision (AI suggestions: what's sent, the caps, never applied automatically);
  - **§14:** a new assumption to recheck ("Workers AI: data use terms and free allocation, checked 2026-12-06").

## Security

- **Admin-only endpoint:** behind Access, with the admin API's existing same-origin checks.
- **No new secret, no new host in the CSP:** the call goes Worker to Workers AI through a binding.
- **Prompt injection:** the input is the owner's own text, and the output is limited to existing names, so the worst case is a wrong chip the owner ignores.
- **Timeout:** 15 seconds; no automatic retries.

## Storage and config

- **One migration**, admin-only (revision 2):

  ```
  tag_guide(name TEXT PRIMARY KEY, grp TEXT CHECK (grp IN ('kind','flavour','theme','class')), meaning TEXT ≤ 200, created_at, updated_at)
  ai_usage(day TEXT PRIMARY KEY, count INTEGER)
  ```

  - **Stored by name**, like `category_tag_suggestions` and `hashtag_rules`, so a guide entry needs no tag row until an item uses it. The guide is the **allowed list** given to the model.
  - **Renames and combines update guide names** in the same batch, as `tags.ts` already does for category suggestions and hashtag rules.
  - **Trashing a tag hides its guide entry** from suggestions; purging removes it.
  - **Edited on the Tags page** in a "Tag guide" section: add, edit or remove an entry, with its group and meaning. Seeded from `tag-cleanup-proposal.md` by the data step, through the same functions, not in the migration: the content is the owner's, and it may change before then.

- **The model may also see the live tags that are on 2 or more public items**, as long as they're in the guide. Answers are checked against the guide only.
- **Wrangler:** an `ai` binding on the admin Worker (staging and production) and the rate-limit binding.
- **Possible owner task:** check whether the deploy API tokens need a Workers AI permission to deploy a Worker with an AI binding (D-115 scopes them narrowly). If they do, the builder tells the owner exactly which permission to add, about 5 minutes in the Cloudflare dashboard.

## Tests

- **Unit (workerd, with a fake AI binding):**
  - answers outside the allowed list are dropped;
  - categories map to the most specific path;
  - chips already on the item are left out;
  - a malformed or oversized answer, or a timeout, gives the plain message;
  - the caps;
  - the photo is read from R2, never accepted from the request;
  - trashed tags are never offered;
  - meanings survive renames and combines.
- **e2e:** the built admin uses a **stub AI binding** in its local test configuration (canned JSON), so tests never call the real service. The bundle check (`check:bundle`) must prove the stub isn't in staging or production builds, the same way it proves the dev bypass isn't (D-35).
- **Leak suite:** not needed (admin-only, D-111). The production crawl runs on the deploy anyway.

## Collisions (Train 2)

- **Migration:** this lane merges **after** lane D and regenerates its migration on top.
- **The item editor:** one line, with the button in its own component.
- This lane owns:
  - `review/index.astro` and `scripts/review.ts`;
  - `scripts/item-tags.ts`;
  - the Tags page;
  - the new `packages/core/src/admin/suggest.ts`;
  - the admin Wrangler config.

## Size, cost, risk

- **Size:** about 3 days (2½ for text, half a day for the photo option), plus the model comparison.
- **Money:** effectively none; the worst case is capped at well under $1 a day.
- **Moving parts:** one Cloudflare binding, two small admin-only tables. No new vendor or secret.
- **What can break:**
  - **poor suggestions.** Guards: the owner's tag guide, the model comparison, and nothing applied without a click;
  - **cost from a loop.** Guards: the caps;
  - **the AI service down.** The button says so; everything else works;
  - **deploy blocked by token permissions.** Checked at build, with an owner task if needed.

## When

Train 2. It goes to production after the tag clean-up is applied, so the first suggestions come from the clean list.
