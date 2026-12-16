---
name: drop-setup
description: Set up a limited release (sneaker drop, ticket presale, restock) in Drops from a product name or URL. Finds the store page, the open time and the variant to buy, saves the drop and schedules its steps.
---

# Set up a drop

1. **Find the page.** Use the URL the person gave. With only a product name, search for the store's own product or release page; avoid resellers.
2. **Read it.** Call `drops_inspect` with the URL (and `timeZone` if the store states times in one, e.g. `ET`). Note:
   - `platform` and `queueSystem` (Queue-it, Cloudflare waiting room…)
   - `product.variants`: match the person's size or option to a variant `id`. Ask if it is ambiguous.
   - `times`: the first candidate is the best. Quote its `evidence.excerpt` back to the person.
   - `kindGuess`: `timed-queue`, `registered` (presale/draw needing sign-up) or `restock`.
   - **`blocked`?** The store refuses servers (common on Shopify). Follow `readInBrowser`: `browser_open` the page and `browser_snapshot` it. Ask the person to select their size and share the resulting address with `?variant=<id>`. If browser tools are unavailable, ask for the page title and visible product text too. Then call `drops_inspect` with `url` set to the browser's address and `page: { title, text }`. Nothing is fetched then.
3. **No time on the page?** Look for the store's announcement (release calendar, newsroom, official social post). Say where the time came from. Never guess one.
4. **Save it.** Confirm the reminder choices. Use `reminders` with only the selected values (`remind`, `preflight`, `open-session` and `confirm-queue`). Record a `wallet` preference only if requested. The store decides which wallets are available. Never collect payment credentials. Call `drops_add` with `url`, `kind`, `opensAt` (ISO, or `YYYY-MM-DDTHH:mm` plus `timeZone`), and `items` (`[{variantId, quantity}]`). The answer includes the checklist and the cart link.
5. **Schedule it.** Call `drops_plan`. If the session provides Station Control and the person approves, use `add_job` with the returned settings. Otherwise direct the person to **Refresh saved drops** in Drops, select the saved drop and choose **Schedule missing steps**. Scheduled checks require operator approval.
6. **Verify.** Offer **Run rehearsal** in the pane. For named notifications or maintenance, use **Edit plan** in Drops. Never grant new unattended tools. A completed agent turn does not establish that stock was checked or the notification reached a device.
7. **Confirm what happened.** Report the local opening time, which jobs were confirmed and what still needs attention. Never promise a push notification or browser watch without evidence.

A registered presale also needs the person to register on the store's site. Remind them and mark `registered` with `drops_readiness` once they confirm.
