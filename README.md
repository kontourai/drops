# Drops

A Station plugin for timed product releases. Drops gets you ready, watches the
page and tells you when it's your turn. **You** check out.

**Watch → Prepare → Waiting room → In line → Your turn → Done**

## A complete Station plugin to learn from

Drops combines a pane, an agent, skills and a bundled tool server.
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
| **Prepares a cart link** | It builds the platform's own public cart link. On Shopify that is `/cart/<variant>:<qty>?storefront=true`, which opens a filled cart. |
| **Plans** | It schedules steps for 24 h, 30 min and 10 min before the release and at release time. For a restock it checks the page every 10 minutes instead. |
| **Keeps you ready** | It keeps a checklist: signed in, address, payment. |
| **Reads the line** | It reads the waiting room: your place in line, the estimated wait, and when it's your turn. |

It never adds to cart, checks out, solves challenges, opens more than one
session, uses proxies or gets around a waiting room.

## Two ways to set up a drop

- **Guided.** In the pane, choose **Add drop** and paste a link. Choose **Look up** or **Enter details manually** to skip the store read. Pick the size, confirm the time and save.
- **Ask the agent.** Tell the Drops agent, for example, *"Set up the Runner 9 drop: https://…, size 9.5"*. After the agent saves it, choose **Refresh saved drops**, select the drop and choose **Schedule missing steps**. This also recovers a partial schedule without duplicating matching jobs.

## Rehearse a watch

Select **Run rehearsal** and **Start test**, or opt in when saving the watch.
Station starts a separate one-time job on the configured agent. One model turn
can cost credits. Drops gives it a short-lived test ID. The test reads the
product, checks the selected variant and time, validates the link locally,
and simulates in-stock, sold-out, blocked and rescheduled releases. It cannot
consume a reminder or advance the live stock baseline. A blocked or ambiguous
read leaves the relevant checks unresolved. Simulations are labeled separately.

**Watch checks** compares the tool result with the automatic run's identity and
time window. A completed chat alone does not pass. Rehearse again after changing
the plan or engine. Run history stays in Automations. **Review with agent**
asks for an explanation and proposed fixes without authorizing changes.

A test sends a separate Station notification. Choose **I received the test
alert** only after seeing it on the device you intend to use. Delivery to a
particular device depends on its subscription, focus and notification settings.
**Send named Station alerts** schedules a product-specific notification for
each timed reminder independently of the agent. The product name may appear
on a lock screen. Changing or removing steps in Drops cancels their pending
alerts. Changes made directly in Automations do not cancel independent alerts.

Use **Edit plan** to choose reminders or accept a detected new opening.
Older watches can have a different set of active reminders. Review the
preselected times and save to keep just those steps. **Maintain this watch**
adds optional checks seven and three days before a release. With the watch open,
Drops checks for missing approved jobs and alerts on refresh. A paused,
edited or duplicate job needs review in Automations. If a save fails partway,
verify both the old and new schedule there before retrying.

**Preferred checkout** records a preference for the merchant's own checkout.
Shop Pay, Apple Pay, Google Pay and PayPal depend on store and device support.
Drops does not connect to a wallet, store payment credentials or place orders.

## Updating safely

Station’s optional plugin update checks can call `station_update_check` before
and after installing a release. It runs the four offline simulations, checks
for duplicate job names and returns the running version, result, count and
a fingerprint of the saved watches. It never visits a store or sends a
notification. Use **Run rehearsal** separately to test a live store read.
The first upgrade from a version without this check needs manual review.

## Agent tools

These are served by `server/drops-mcp.mjs`:

| Tool | Approval | Does |
|---|---|---|
| `drops_inspect` | auto | Reads a URL: platform, waiting room, product and variants, times with evidence, and a cart link preview |
| `drops_add` / `drops_update` / `drops_remove` | asks | Saves, changes or removes a drop (fills gaps from `drops_inspect`) |
| `drops_list` / `drops_get` | auto | Lists drops with countdowns, or shows one drop with its timeline |
| `drops_check` | auto | Re-reads the page and reports changes such as a restock, a sell-out or a moved time |
| `station_update_check` | asks | Rehearses offline and fingerprints saved watches for Station |
| `drops_rehearse` | asks | Prepares an isolated test or records your confirmation of its alert |
| `drops_read_page` | auto | Classifies a page the agent has open: waiting room, available, your turn and so on |
| `drops_plan` | auto | Plans scheduler jobs, ready for `station-control add_job` |
| `drops_checkout_link` / `drops_readiness` | auto | Builds the cart link, or updates the checklist |

Bad input gets back `{ "refused": true, "message": "…" }`.

**Stores that refuse servers.** When a store requires a browser, Drops returns
`{ "blocked": true, "readInBrowser": [...], "partial": {...} }`. An agent with approved browser tools
can read the page in your Station browser and passes what it saw as `page`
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

1. For agent-driven stock checks, set up a **Station engine** model connection
   that supports tool calls. The pane also supports external engines through
   Station's authenticated MCP UI bridge. With an external engine, timed
   reminders run in dedicated agent chats. Enable **Plugin tools for external
   engines** on a supporting Station, grant only the required unattended
   tools and run a rehearsal before relying on stock checks. You can still use **Check now** in the pane.
2. For a sidebar app, turn on the **Plugin apps** Feature Preview. In
   **Apps › Library › Install plugin**, paste the absolute path to
   `out/station-drops`. Use this same path for updates. If **Plugin Agent
   engine choice** is on, choose **Station** for Drops in the install preview.
3. Review the permissions and install. In **Apps › Library › Drops** choose
   **Add to my apps**. Without the preview, use **Workspace views › + Add pane**
   in a project. If a configuration change interrupts loading, choose **Refresh**.

### Scheduled checks

Station requires a separate operator decision before a plugin agent can run
tools unattended. With the selected Station's URL in `STATION_URL` and its
operator credential in `STATION_TOKEN`, run these from the Drops checkout.

```sh
node scripts/scheduled-checks.mjs            # inspect effective permissions
node scripts/scheduled-checks.mjs --enable   # allow drops_get, drops_check and drops_plan
node scripts/scheduled-checks.mjs --disable  # remove those three permissions
```

Enable only if you want the Drops agent to read saved drops, plan steps and
check their pages without prompting. Checks write stock and timing changes to
the local timeline. These permissions apply to all unattended runs of this
agent. The helper preserves other permissions. Browser interaction still needs
a person. The pane saves the drop even if scheduling is unavailable. After
enabling checks, choose **Retry scheduling** or **Schedule missing steps**.

Station hosts with one-time deadline support wake for the next scheduled job.
Older hosts check once a minute. Keep the host awake. Agent turns and alert
delivery can add delay. For a fast sale, open your tab
early and use the countdown. Completed one-shot jobs stay disabled in
Automations for history.

With tool access, a restock watch checks the selected variants every ten minutes. A different
size becoming available won't trigger a stock alert. Browser-only stores need
an approved browser session or a page observation from you. Keep the original
waiting-room tab open. A scheduled reminder alone cannot confirm your position.
Choose **Remove drop** and confirm to delete outstanding jobs that match the
current plan. Review edited or older jobs in **Automations**, including after
changing a release time or removing a drop through the agent.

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

Enable **Plugin apps** and configure a Station model connection first.
The smoke test installs or updates the staged package and adds the sidebar app.
It checks agent health, the pane bundle, variant selection, readiness, a queue
transition, four timed jobs, a repeating job and loopback refusal. It removes
the test jobs and drops. It leaves the plugin and app installed. It does not
grant unattended access, run the jobs or contact a retailer.

#### Exercise a scheduled tool call

Use a dedicated test Station. Start `node scripts/smoke-model.mjs` in another
terminal. Configure its loopback address on port 44619 as the test Station's
only Ollama connection and select `drops-smoke` as the default model. Install
with the smoke test above, then run the following with the same environment.

```sh
node scripts/scheduled-checks.mjs --enable
node scripts/station-smoke.mjs --run-check
node scripts/scheduled-checks.mjs --disable
```

The second command triggers the repeating job through Station, verifies a separate rehearsal against a guarded URL and its automatic run receipt, then waits
up to 105 seconds for a separate timed reminder to run automatically. The
fixture responds with a tool call carrying a synthetic stock observation.
Both runs must finish and save the stock change. The reminder must also
disable itself. This tests scheduling and tool execution. Model judgement,
browser access and notification delivery need separate checks.

## License

Apache-2.0
