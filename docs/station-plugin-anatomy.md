# Anatomy of a Station plugin, by example

Drops combines a pane, a bundled tool server, an agent and skills. This guide
shows how the parts fit together and where to test each one.

```mermaid
flowchart LR
  subgraph plugin["drops (one folder Station installs)"]
    pane["Pane<br/>src/index.tsx"]
    agent["Agent<br/>agents/drops/agent.json"]
    skills["Skills<br/>skills/*/SKILL.md"]
    server["MCP server<br/>server/drops-mcp.mjs"]
    core["Core library<br/>packages/core"]
  end
  pane -- "callTool or MCP UI bridge" --> server
  pane -- "useSendToChat('drops:drops')" --> agent
  pane -- "createJob()" --> sched[(Station scheduler)]
  agent -- "agent-plugin-…_drops_*" --> server
  agent -. "add_job when available" .-> sched
  agent -- "browser_open / browser_snapshot" --> browser[[Station browser]]
  sched -- "runs a prompt at T-minus" --> agent
  server --> core
  core -- "guarded fetch" --> web((store pages))
```

## 1. The manifest: `plugin.json` + `mcp.json`

[`plugin.json`](../plugin.json) is an [Agent Plugins 1.0](https://agent-plugins.org)
manifest. Everything Station-specific lives under
`extensions["io.kontourai.station"]`:

| Field | Here | Why |
|---|---|---|
| `entrypoint` | `./src/index.tsx` | Station builds the pane from source at install time |
| `permissions` | `navigation.dock`, `tools.invoke`, `agents.invoke` | Opening the chat dock, `callTool`, and chat handoff to the agent |
| `agents` | `drops` → `agents/drops/agent.json` | The agent ships with the plugin |
| `workspacePanes` | one pane, renderer `drops-workspace` | Must match a key of `components` exported by the entrypoint |

[`mcp.json`](../mcp.json) declares the plugin's own MCP server. Only two
placeholders are expanded: `${PLUGIN_ROOT}` (the installed package) and
`${PLUGIN_DATA}` (a per-installation data directory, which Drops stores its
`drops.json` in).

**Proof:** [`tests/manifest.test.ts`](../tests/manifest.test.ts) runs Station's
own `parseAgentPluginManifest` and fails on any error *or warning*.

## 2. Naming the plugin's MCP server

Station doesn't call the server `drops`. It names it
`agent-plugin-<first 24 hex of sha256("<plugin>\0<server>")>`, here
`agent-plugin-ee4b22c88ecfb78ecd25849a`. Its tools are
`<that id>_<tool name>`. You need the full name in three places:

- the agent's `tools.mcpServers` and `tools.autoApprove` ([agent.json](../agents/drops/agent.json));
- the pane's `callTool` tool name ([`src/api.ts`](../src/api.ts), `TOOL_PREFIX`).

Rename the plugin or the server and all three change. **Proof:** the manifest
test computes the hash and checks every place that uses it.

## 3. An MCP server with no install step

Station runs `npm install --ignore-scripts` in the plugin folder at install
time, with a short timeout. So the plugin's root
[`package.json`](../package.json) has **no dependencies at all**, and the
server ships prebuilt:

- [`scripts/bundle-server.mjs`](../scripts/bundle-server.mjs) bundles
  [`server/src`](../server/src) and the core library with esbuild into one
  committed file, `server/drops-mcp.mjs`.
- CI fails if the committed bundle doesn't match the source (`git diff --exit-code`).
- Development dependencies live in [`tooling/`](../tooling/package.json), a
  separate pnpm workspace package, so they never reach the install.

**Proof:** [`tests/server.process.test.ts`](../tests/server.process.test.ts)
spawns the bundled file over stdio, just as Station does, against a local
fake store.

## 4. Tools for agents *and* for the pane

The same 11 tools serve both callers:

- **The agent** calls them as `agent-plugin-…_drops_add`. Reads are in
  `autoApprove`; anything that changes data (`drops_add`, `drops_update`,
  `drops_remove`) asks the person first.
- **The pane** on the Station engine calls them with `callTool(agentId, toolName, args)` from
  `@kontourai/station-sdk`. Two details:
  - `callTool` takes the **clean** agent id (`drops`). `useSendToChat`
    takes the **plugin-qualified** one (`drops:drops`).
  - Station hands the pane the tool's first text block, JSON-parsed.
- With an external engine, the pane calls Station's MCP UI bridge using the
  SDK's authenticated transport, the plugin's own server id and the original
  tool name. It reads `structuredContent.result`. The pane chooses a transport
  before calling the tool so a failed save never triggers a second write.

**Expected failures are results, not errors.** Station replaces the text of
any plugin tool result marked `isError` with a generic "MCP tool call failed"
(a tool server's error text can carry secrets, so Station never passes it on). If the person
should read the reason, return it as data. Drops answers
`{ "refused": true, "message": "…" }`, and the pane's
[`tool()`](../src/api.ts) turns that into an error with the real message.

## 5. The agent and its skills

[`agents/drops/agent.json`](../agents/drops/agent.json) gives the agent its
prompt, its tool servers (`mcpMode: "add"` keeps the harness's own integrations alongside them) and what
runs without asking. [`skills/`](../skills) holds portable skills for the
two jobs, setup and watch, written as numbered steps that call the tools.

- **Browser access depends on the host.** Listing the built-in browser server
  in the manifest cannot add browser support to an engine. Ask the person
  for a page observation when the session lacks browser tools or approval.
- **The pane hands work to the agent** with `useSendToChat('drops:drops')`:
  "Set up with agent", "Watch with agent", "Let the agent read it".

## 6. Scheduling: plugins plan, the scheduler runs

A plugin can't run code on a timer. Instead `drops_plan`
([`server/src/plan-jobs.ts`](../server/src/plan-jobs.ts)) returns ready-made
scheduler jobs, and either caller creates them:

- the pane with `createJob(apiBase, job)` from `@kontourai/station-sdk/client`;
- the agent with `add_job` when the session offers Station Control. Otherwise
  the person chooses **Schedule missing steps** in the pane.

The pane checks for explicit [operator approval](../README.md#scheduled-checks)
before scheduling. Station ignores unattended permissions supplied by the
plugin itself. A successful job creation alone cannot establish that the
agent can use its tools at run time.

Each job is `{ kind: "at", timeMs, deleteAfterRun: true }` (or `every` for a
restock) whose prompt tells the agent exactly which tools to call, with the
rules repeated, because a scheduled run starts with no conversation.

## 7. Reading the web politely, and when you can't

Every page read goes through `@kontourai/forage`
([`packages/core/src/fetch.ts`](../packages/core/src/fetch.ts)). It refuses
private and loopback addresses even after DNS, follows robots.txt and waits at
least 1 s between requests to a host. **Proof:**
[`fetch.test.mjs`](../packages/core/tests/node/fetch.test.mjs) runs a real
listener on loopback and checks that no request reaches it.

Many stores refuse any server (Shopify answers 429). Don't disguise the
server as a browser. Use the person's browser:

1. The tool returns `{ blocked, readInBrowser, partial }`.
2. The agent follows `readInBrowser` with `browser_open` and `browser_snapshot`.
3. It calls the same tool again with `page: { title, text }`, and nothing is
   fetched.

The analysis is a pure function, `analyzePage`, so fetched HTML and a browser
outline go through the same code.

## 8. The pane

[`src/DropsWorkspace.tsx`](../src/DropsWorkspace.tsx) and
[`src/AddDrop.tsx`](../src/AddDrop.tsx) are ordinary React. The host provides
React and the SDK (don't bundle them). The CSS uses Station's `--k-*` tokens
with fallbacks, so the pane follows the theme. The pane takes an optional
`api` prop, so tests render it with a fake and Station renders it with the real
`stationApi`.

**Proof:** [`tests/ui.test.tsx`](../tests/ui.test.tsx) drives the guided flow,
the blocked-store choices and the agent handoff. [`scripts/build-ui.ts`](../scripts/build-ui.ts)
builds the pane with Station's own `buildPlugin` in a clean copy, the way an
install does.

## 9. What a person does after installing

- **A pane that needs no project can be an app of its own.** Drops' one mode
  declares no `contextRequirement`, so with the **Plugin apps** Feature
  Preview on, **Apps › Library** offers **Add to my apps**. That gives it a
  sidebar row that opens it full-screen. Setting `contextRequirement.project:
  true` instead would limit it to a project's **Workspace views › + Add pane**.
- **Choose the Station engine for Drops.** The SDK's `callTool` looks up a
  running Station agent. An external engine may appear in the catalog without
  a Station tool runtime. The pane can still read and edit saved drops
  through the MCP UI bridge. External agents receive reminders in dedicated
  conversations, but Station may withhold the environment-dependent plugin
  server from the engine. Verify an actual tool call before relying on an
  unattended check. Never embed a person's connection id in a plugin.

## 10. Testing against a real Station

[`scripts/station-smoke.mjs`](../scripts/station-smoke.mjs) installs the plugin
into a running Station and drives it only through Station's routes: preview,
install, personal app, pane bundle, agent health, tool calls, timed and
repeating scheduler jobs, and a refused address. Enable **Plugin apps** first.

Run it against an **isolated** instance, with its own home and ports, never
your everyday Station. A tool route needs a launchable model for the agent to
load; Station's `scripts/dev-scripted-model.mjs` provides a free one.

## Make your own from this

1. Copy the repo and rename `drops` in `plugin.json`, `mcp.json`, `agents/`
   and `src/api.ts`.
2. Run `npm test`: the manifest test fails and prints the new server id. Put
   it in `agent.json` and `TOOL_PREFIX`.
3. Replace `packages/core` with your domain and `server/src/server.ts` with
   your tools. Keep the `ok` / `fail` result shape.
4. `npm run package`, then **Apps › Library › Install plugin** with the
   `out/` path.
