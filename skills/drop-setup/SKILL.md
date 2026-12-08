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
   - **`blocked`?** The store refuses servers (common on Shopify). Follow `readInBrowser`: `browser_open` the page and `browser_snapshot` it. Ask the person for their size, select it (`browser_click`) and snapshot again so the address carries `?variant=<id>`. Then call `drops_inspect` with `url` set to the browser's address and `page: { title, text }`. Nothing is fetched then.
3. **No time on the page?** Look for the store's announcement (release calendar, newsroom, official social post). Say where the time came from. Never guess one.
4. **Save it.** Call `drops_add` with `url`, `kind`, `opensAt` (ISO, or `YYYY-MM-DDTHH:mm` plus `timeZone`), and `items` (`[{variantId, quantity}]`). The answer includes the checklist and the cart link.
5. **Schedule it.** Call `drops_plan` and create each job with `station-control_add_job`, passing `name`, `displayName`, `agent`, `schedule` and `prompt` unchanged.
6. **Tell the person** in three short lines: when it opens (their local time), what will happen (page opens at T-10, they get a push when it is their turn), and which checklist items need them.

A registered presale also needs the person to register on the store's site; remind them and mark `registered` with `drops_readiness` once they confirm.
