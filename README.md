# Drops

A Station plugin for timed product releases. Drops gets you ready, watches the
page and tells you when it's your turn. **You** check out.

**Watch → Prepare → Waiting room → In line → Your turn → Done**

## A complete Station plugin to learn from

Drops uses every part a Station plugin can have, and each part is tested.
[**Anatomy of a Station plugin**](docs/station-plugin-anatomy.md) walks
through them:

| Part | Where | Shows |
|---|---|---|
| Manifest | [`plugin.json`](plugin.json), [`mcp.json`](mcp.json) | Agent Plugins 1.0, the Station extension, checked by Station's own parser |
| MCP server | [`server/`](server/src/server.ts) | Shipped prebuilt, so installing needs no dependencies; one set of tools serves the agent and the pane |
| Agent and skills | [`agents/`](agents/drops/agent.json), [`skills/`](skills) | Auto-approved reads, writes that ask, browser use with approval |
| Pane | [`src/`](src/DropsWorkspace.tsx) | `callTool`, chat handoff, theme tokens, a guided flow |
| Scheduling | [`server/src/plan-jobs.ts`](server/src/plan-jobs.ts) | Tools that plan; the scheduler runs agent prompts at set times |
| Testing | [`tests/`](tests), [`scripts/station-smoke.mjs`](scripts/station-smoke.mjs) | stdio server, pane, manifest, and a live install into an isolated Station |

To make your own, see [Make your own from this](docs/station-plugin-anatomy.md#make-your-own-from-this).

## What it does

| | |
|---|---|
| **Finds the details** | It reads a product page and finds the platform (Shopify, WooCommerce, BigCommerce, Salesforce Commerce, Magento, Squarespace), the waiting room (Queue-it, Cloudflare, Akamai), the variants with their ids, and the release time. It shows the evidence for each time it finds. |
| **Fills the cart** | It builds the platform's own public cart link. On Shopify that is `/cart/<variant>:<qty>?storefront=true`, which opens a filled cart. |
| **Plans** | It schedules steps for 24 h, 30 min and 10 min before the release and at release time. For a restock it checks the page every 10 minutes instead. |
| **Keeps you ready** | It keeps a checklist: signed in, address, payment. |
| **Reads the line** | It reads the waiting room: your place in line, the estimated wait, and when it's your turn. |

It never adds to cart, checks out, solves challenges, opens more than one
session, uses proxies or gets around a waiting room.

## Two ways to set up a drop

- **Guided.** In the pane, choose **Add drop** and paste a link. Then pick the size, confirm the time and save.
- **Ask the agent.** Tell the Drops agent, for example, *"Set up the Runner 9 drop: https://…, size 9.5"*. It calls the same tools and schedules the steps through Station's scheduler.

## Agent tools

These are served by `server/drops-mcp.mjs`:

| Tool | Approval | Does |
|---|---|---|
| `drops_inspect` | auto | Reads a URL: platform, waiting room, product and variants, times with evidence, and a cart link preview |
| `drops_add` / `drops_update` / `drops_remove` | asks | Saves, changes or removes a drop (fills gaps from `drops_inspect`) |
| `drops_list` / `drops_get` | auto | Lists drops with countdowns, or shows one drop with its timeline |
| `drops_check` | auto | Re-reads the page and reports changes such as a restock, a sell-out or a moved time |
| `drops_read_page` | auto | Classifies a page the agent has open: waiting room, available, your turn and so on |
| `drops_plan` | auto | Plans scheduler jobs, ready for `station-control add_job` |
| `drops_checkout_link` / `drops_readiness` | auto | Builds the cart link, or updates the checklist |

Bad input gets back `{ "refused": true, "message": "…" }`.

**Stores that refuse servers.** Most Shopify stores answer 429 to anything
that isn't a browser, and Drops doesn't pretend to be one. Instead it answers
`{ "blocked": true, "readInBrowser": [...], "partial": {...} }`. The agent
then reads the page in your Station browser and passes what it saw as `page`
(`{ title, text }` from `browser_snapshot`). The variant id comes from the
store's own address after a size is picked (`?variant=<id>`). In the pane,
choose **Let the agent read it**, or **Fill it in myself** and paste that link.

All page reads go through `@kontourai/forage`: guarded egress (no private or
loopback addresses), robots.txt, and at least 1 s between requests to a host.

## Layout

```
packages/core   @kontourai/drops: detection, times, cart links, queue reading, store (no Station dependency)
server/src      MCP server  ->  server/drops-mcp.mjs (committed bundle; Station runs it with no install step)
src             the pane (React; Station's SDK is provided by the host)
agents, skills  the Drops agent and its setup and watch skills
tooling         dev dependencies; the plugin's package.json has none, because Station runs npm install in it at install time
```

## Install in Station

```sh
npm run package   # writes out/station-drops: only what Station installs
```

Then in Station go to **Apps › Library › Install plugin**, paste the
`out/station-drops` path, review and install. Then:

1. **Open it.** With the **Plugin apps** Feature Preview on, open
   **Apps › Library › Drops** and choose **Add to my apps** beside the Drops
   pane. Drops gets its own row under **Apps** in the sidebar, with no project
   needed. On a Station without that preview, open a project and under
   **Workspace views** choose **+ Add pane › Drops**.
2. **Pick the agent's engine.** If Station shows *Agent "Drops" needs setup*,
   open **Agents › Drops** and choose an engine you have (Claude Code, Codex
   or a Station model connection). Stations built after 8 December 2026 keep
   this choice when Drops updates; older ones reset it.

## Develop

```sh
pnpm install
npm run typecheck
npm test          # core (node:test) + bundled server over stdio + pane + manifest
npm run build     # builds the pane the way a Station install does
```

`npm test` rebuilds `server/drops-mcp.mjs`. Commit it with any change under
`server/src` or `packages/core/src`; CI fails if it is stale.

### Against a running Station

Use an isolated instance: its own home and ports, never your everyday Station.

```sh
STATION_URL=http://127.0.0.1:<port> STATION_TOKEN=<paired credential> node scripts/station-smoke.mjs
```

This installs the plugin from a clean copy, then checks the pane bundle and the
agent. Through Station's own routes it adds a drop, reads a waiting room, plans
jobs, creates and deletes a scheduler job, refuses a loopback URL and removes
the drop.

## License

Apache-2.0
