# Agent Guide

- Drops is a readiness assistant. It must never add to cart, check out, solve
  challenges, run several sessions, use proxies or get around waiting rooms.
  Keep that rule in the agent prompt, the job prompts and the tests.
- `packages/core` has no Station dependency. Page reads go only through
  `forageFetcher` (guarded egress, robots.txt, politeness).
- The plugin's root `package.json` keeps no dependencies: Station runs
  `npm install` in the plugin at install time. Dev dependencies live in `tooling/`.
- `server/drops-mcp.mjs` is generated (`npm test` or `cd tooling && npm run build:server`).
  Commit it with source changes; never edit it by hand.
- Expected refusals return `{refused, message}`, not `isError`: Station hides
  plugin error text.
- Verify: `npm run typecheck && npm test && npm run build`. For a live check, run
  `scripts/station-smoke.mjs` against an isolated Station (own home,
  non-default ports, never 3141 or 3000).
