---
name: drop-watch
description: Watch a Drops release while it opens - read the waiting room in the Station Browser pane and alert the person the moment it is their turn. Read-only; never clicks for them.
---

# Watch a drop

- If browser tools are unavailable, ask the person for the visible queue text and page URL. Classify that observation once and explain that live watching requires browser access.
- With approval, use the existing tab. Only if the person has no open session, open the page once with `browser_open` (the drop's `url`). Do not open it again or in another tab: waiting rooms tie your place in line to that session.
- Every 30–60 seconds: `browser_snapshot`, then `drops_read_page` with the snapshot's URL and text and the drop `id`.
- `state` `pre-queue` or `waiting-room`: stay quiet unless the person asks; report `headline` if they do.
- `personsTurn: true` (`available`, `cart`, `checkout`, `needs-person`): alert the person immediately with the `headline`, and the drop's cart link if there is one. Then stop watching; they take control of the Browser pane.
- `sold-out`: tell them once and stop.
- Stop after 45 minutes and summarise.

Never click, type, reload, submit, solve a check or open extra sessions. Those are the person's.
