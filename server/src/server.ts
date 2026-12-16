import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { McpServer } from '@modelcontextprotocol/server';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import * as z from 'zod/v4';
import {
  analyzePage,
  buildCheckoutLink,
  classifyPage,
  type Drop,
  DropInputError,
  DropStore,
  forageFetcher,
  formatInZone,
  inspectUrl,
  type InspectResult,
  type PageFetcher,
  pollIntervalMinutes,
  productPageLink,
  summarizeCheck,
} from '@kontourai/drops';
import { checkProbe, rehearsalJob, simulateRelease } from './rehearsal.js';
import { jobsFor } from './plan-jobs.js';

export const VERSION = '0.3.0';
const USER_AGENT = `StationDrops/${VERSION} (+https://github.com/kontourai/drops)`;

export interface ServerDeps {
  readonly store: DropStore;
  readonly fetcher: PageFetcher;
  readonly now: () => number;
  readonly agentSlug: string;
}

const kind = z.enum(['timed-queue', 'registered', 'restock']);
const platform = z.enum(['shopify', 'woocommerce', 'bigcommerce', 'salesforce-commerce', 'magento', 'squarespace', 'unknown']);
const queueSystem = z.enum(['queue-it', 'cloudflare-waiting-room', 'akamai-visitor-prioritization', 'unknown']);
const items = z.array(z.object({ variantId: z.string().describe('Variant id from drops_inspect'), quantity: z.number().int().min(1).max(99) })).max(10);
const preferences = {
  reminders: z.array(z.enum(['remind', 'preflight', 'open-session', 'confirm-queue'])).min(1).max(4).optional(),
  wallet: z.enum(['Store checkout', 'Shop Pay', 'Apple Pay', 'Google Pay', 'PayPal', 'Other wallet']).optional(),
  maintain: z.boolean().optional(),
  alerts: z.boolean().optional(),
};
const channel = z.enum(['push', 'sound', 'inbox']);
/** What a browser showed: pass it instead of letting Drops fetch the page. */
const observedPage = z
  .object({
    title: z.string().max(400).optional(),
    text: z.string().max(200_000).optional().describe('browser_snapshot outline or visible text'),
    html: z.string().max(2_000_000).optional(),
    productJson: z.string().max(1_000_000).optional().describe("Shopify /products/<handle>.js body read in the browser"),
  })
  .describe('What the Station browser showed for this page; nothing is fetched when this is given');

function ok(data: unknown) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(data, null, 1) }], structuredContent: { result: data } as Record<string, unknown> };
}

/**
 * An expected refusal (bad input, unreadable page) is an ordinary result, not
 * an MCP error: Station replaces every plugin `isError` text with a generic
 * "MCP tool call failed", which would hide the reason from the pane.
 */
function fail(message: string) {
  const data = { refused: true, message };
  return { content: [{ type: 'text' as const, text: JSON.stringify(data) }], structuredContent: { result: data } as Record<string, unknown> };
}

async function guard<T>(fn: () => Promise<T>) {
  try {
    return ok(await fn());
  } catch (error) {
    if (error instanceof DropInputError) return fail(error.message);
    throw error;
  }
}

/** The compact view agents and the pane list from. */
export function brief(drop: Drop, now: number) {
  const opens = drop.opensAt ? Date.parse(drop.opensAt) : null;
  return {
    id: drop.id,
    name: drop.name,
    retailer: drop.retailer,
    kind: drop.kind,
    status: drop.status,
    url: drop.url,
    opensAt: drop.opensAt,
    opensLocal: opens !== null ? formatInZone(opens, drop.timeZone ?? 'UTC') : null,
    minutesUntilOpen: opens !== null ? Math.round((opens - now) / 60_000) : null,
    ready: `${drop.readiness.filter((r) => r.state === 'ready').length}/${drop.readiness.length}`,
    checkoutUrl: drop.checkout?.url ?? null,
    available: drop.lastCheck?.error ? null : drop.lastCheck?.available ?? null,
  };
}

export function createServer(deps: ServerDeps): McpServer {
  const { store, fetcher, now } = deps;
  const server = new McpServer({ name: 'drops', version: VERSION });

  server.registerTool(
    'drops_inspect',
    {
      description:
        'Read a product or release page (read-only). Returns the store platform, any waiting-room system, product name, variants with their ids and stock, candidate open times with the quote each came from, a guess at how it sells, and a cart-link preview. Use it before drops_add. Many stores refuse servers: then the result is {blocked, readInBrowser, partial}; follow readInBrowser with the Station browser and call drops_inspect again with page set to what the browser showed (nothing is fetched then).',
      inputSchema: z.object({
        url: z.string().url().describe("The page, or the browser's current address (it may carry ?variant=<id>)"),
        timeZone: z.string().optional().describe('Zone for times the page states without one, e.g. America/New_York or ET'),
        page: observedPage.optional(),
      }),
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ url, timeZone, page }) => {
      if (page) return ok(analyzePage({ url, ...page }, { now: now(), defaultTimeZone: timeZone ?? null }));
      const result = await inspectUrl(url, { fetcher, now, defaultTimeZone: timeZone ?? null });
      if (result.ok) return ok(result.report);
      return result.blocked ? ok(result.blocked) : fail(`Could not read the page: ${result.error}`);
    },
  );

  server.registerTool(
    'drops_add',
    {
      description:
        'Save a release to watch. Give the page URL and kind; give opensAt (ISO, or YYYY-MM-DDTHH:mm with timeZone) for a timed release and the variant ids to buy. Missing platform, name or waiting room are filled by reading the page. Returns the drop with its readiness checklist, T-minus plan and cart link. Then call drops_plan to schedule it.',
      inputSchema: z.object({
        url: z.string().url(),
        kind,
        name: z.string().max(120).optional(),
        retailer: z.string().max(80).optional(),
        opensAt: z.string().optional(),
        timeZone: z.string().optional(),
        leadMinutes: z.number().int().min(1).max(120).optional().describe('How early to open the page and join the waiting room (default 10)'),
        items: items.optional(),
        ...preferences,
        notify: z.array(channel).optional(),
        platform: platform.optional(),
        queueSystem: queueSystem.optional(),
        straightToCheckout: z.boolean().optional().describe('Shopify: link straight to checkout instead of the cart'),
        discountCode: z.string().max(40).optional(),
      }),
    },
    async (input) =>
      guard(async () => {
        let filled = input;
        if (!input.platform || !input.name) {
          const result = await inspectUrl(input.url, { fetcher, now, defaultTimeZone: input.timeZone ?? null });
          const r = result.ok ? result.report : result.blocked?.partial;
          if (r) {
            filled = {
              ...input,
              platform: input.platform ?? r.platform.value,
              queueSystem: input.queueSystem ?? r.queueSystem?.value,
              name: input.name ?? r.product.name ?? undefined,
              opensAt: input.opensAt ?? (input.kind !== 'restock' ? r.times[0]?.at : undefined),
            };
          }
        }
        const drop = await store.add(filled);
        return { drop, next: 'Call drops_plan with this id to get the scheduler jobs to create.' };
      }),
  );

  server.registerTool(
    'station_update_check',
    {
      description: 'Rehearse release classification offline and fingerprint saved watches. No network, scheduling or purchases.',
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => guard(async () => {
      const drops = (await store.list()).sort((a, b) => a.id.localeCompare(b.id));
      const checks = simulateRelease();
      const valid = drops.every(drop => {
        const jobs = jobsFor(drop, deps.agentSlug, now());
        return new Set(jobs.map(job => job.name)).size === jobs.length;
      });
      return {
        version: VERSION,
        ok: valid && checks.length === 4 && checks.every(check => check.passed),
        count: drops.length,
        fingerprint: createHash('sha256').update(JSON.stringify(drops)).digest('hex'),
      };
    }),
  );

  server.registerTool(
    'drops_list',
    { description: 'List saved drops, soonest first, in a compact form.', inputSchema: z.object({}), annotations: { readOnlyHint: true } },
    async () => ok((await store.list()).map((d) => brief(d, now()))),
  );

  server.registerTool(
    'drops_get',
    { description: 'One drop in full: checklist, plan, cart link, last check and timeline.', inputSchema: z.object({ id: z.string() }), annotations: { readOnlyHint: true } },
    async ({ id }) => {
      const drop = await store.get(id);
      return drop ? ok(drop) : fail(`No drop with id "${id}".`);
    },
  );

  server.registerTool(
    'drops_update',
    {
      description: 'Change a drop: open time, kind, items, lead time, notification channels or status. The plan and cart link are rebuilt; checklist answers are kept.',
      inputSchema: z.object({
        id: z.string(),
        name: z.string().max(120).optional(),
        kind: kind.optional(),
        opensAt: z.string().nullable().optional(),
        timeZone: z.string().optional(),
        leadMinutes: z.number().int().min(1).max(120).optional(),
        items: items.optional(),
        ...preferences,
        notify: z.array(channel).optional(),
        straightToCheckout: z.boolean().optional(),
        discountCode: z.string().max(40).optional(),
        status: z.enum(['watching', 'scheduled', 'live', 'in-queue', 'your-turn', 'checkout', 'done', 'missed', 'cancelled']).optional(),
      }),
    },
    async ({ id, ...patch }) => guard(() => store.update(id, patch)),
  );

  server.registerTool(
    'drops_remove',
    { description: 'Delete a drop. Its scheduler jobs must be removed separately.', inputSchema: z.object({ id: z.string() }), annotations: { destructiveHint: true } },
    async ({ id }) => ok({ removed: await store.remove(id) }),
  );

  server.registerTool(
    'drops_rehearse',
    {
      description: 'Prepare a separate five-minute rehearsal for the scheduler. Submit its job exactly once. Only acknowledge a test notification on explicit user confirmation.',
      inputSchema: z.object({ id: z.string(), acknowledge: z.string().optional() }),
    },
    async ({ id, acknowledge }) => guard(async () => {
      if (acknowledge !== undefined) return store.finishRehearsal(id, acknowledge);
      const drop = await store.startRehearsal(id);
      return { job: rehearsalJob(drop, deps.agentSlug), token: drop.rehearsal!.token };
    }),
  );

  server.registerTool(
    'drops_check',
    {
      description:
        "Look at a drop's page now (one polite request, two on Shopify) and compare with the last look. Returns what changed (back in stock, open time moved, sold out) and records it. Tell the person only when changes is non-empty. If the store refuses servers the result has blocked and readInBrowser: read the page in the Station browser and call drops_check again with page.",
      inputSchema: z.object({ id: z.string(), url: z.string().url().optional().describe("The browser's current address, with page"), page: observedPage.optional() }),
      annotations: { openWorldHint: true },
    },
    async ({ id, url, page }) =>
      guard(async () => {
        if (id.startsWith('probe_')) {
          if (page || url) throw new DropInputError('Rehearsals require a fresh read of the saved product.');
          return checkProbe(id, deps);
        }
        const drop = await store.get(id);
        if (!drop) throw new DropInputError(`No drop with id "${id}".`);
        const result: InspectResult = page
          ? { ok: true, report: analyzePage({ url: url ?? drop.url, ...page }, { now: now(), defaultTimeZone: drop.timeZone }) }
          : await inspectUrl(drop.url, { fetcher, now, defaultTimeZone: drop.timeZone });
        const { summary, changes } = summarizeCheck(result, drop.lastCheck, new Date(now()).toISOString(), drop.items.map((item) => item.variantId));
        await store.setCheck(id, summary);
        for (const change of changes) {
          if (change.kind === 'error' && drop.lastCheck?.error === summary.error) continue;
          const stockStatus = change.kind === 'available' ? 'live' : change.kind === 'sold-out' ? 'watching' : undefined;
          await store.record(id, `check:${change.kind}`, change.note, drop.kind === 'restock' ? stockStatus : undefined);
        }
        if (!result.ok && result.blocked) {
          return { blocked: true, message: result.blocked.message, readInBrowser: result.blocked.readInBrowser, checkoutUrl: drop.checkout?.url ?? null };
        }
        const msUntil = drop.opensAt ? Date.parse(drop.opensAt) - now() : null;
        return {
          changes,
          summary,
          checkoutUrl: drop.checkout?.url ?? null,
          nextCheckInMinutes: pollIntervalMinutes(drop.kind, msUntil),
        };
      }),
  );

  server.registerTool(
    'drops_readiness',
    {
      description: 'Mark a checklist item ready, needing a check, or later. Unknown item ids are added to the checklist.',
      inputSchema: z.object({ id: z.string(), item: z.string().max(40), state: z.enum(['ready', 'check', 'later', 'unknown']), detail: z.string().max(200).optional() }),
    },
    async ({ id, item, state, detail }) => guard(() => store.setReadiness(id, item, state, detail)),
  );

  server.registerTool(
    'drops_read_page',
    {
      description:
        'Classify what a shopping or waiting-room page shows from its URL and visible text (e.g. a browser_snapshot): pre-queue, waiting room with position and wait, available, sold out, cart, checkout, or a check only a person can do. With id, records status changes on the drop. When personsTurn is true, alert the person immediately. Never click for them.',
      inputSchema: z.object({ url: z.string(), title: z.string().optional(), text: z.string().max(200_000), id: z.string().optional() }),
    },
    async ({ url, title, text, id }) =>
      guard(async () => {
        const reading = classifyPage({ url, title: title ?? null, text });
        if (id) {
          const drop = await store.get(id);
          if (!drop) throw new DropInputError(`No drop with id "${id}".`);
          const status =
            reading.state === 'waiting-room' || reading.state === 'pre-queue'
              ? 'in-queue'
              : reading.state === 'checkout'
                ? 'checkout'
                : reading.personsTurn
                  ? 'your-turn'
                  : reading.state === 'sold-out'
                    ? 'missed'
                    : undefined;
          const last = drop.timeline.at(-1);
          if (status && (status !== drop.status || last?.note !== reading.headline)) {
            await store.record(id, `page:${reading.state}`, reading.headline, status);
          }
        }
        return reading;
      }),
  );

  server.registerTool(
    'drops_plan',
    {
      description:
        'The Station scheduler jobs that run this drop: one-shot T-minus jobs for a timed release, or a repeating check for a restock. Create each with the Station scheduler (agent, schedule and prompt as given). Re-run after changing the open time.',
      inputSchema: z.object({ id: z.string() }),
      annotations: { readOnlyHint: true },
    },
    async ({ id }) => {
      const drop = await store.get(id);
      return drop ? ok({ jobs: jobsFor(drop, deps.agentSlug, now()) }) : fail(`No drop with id "${id}".`);
    },
  );

  server.registerTool(
    'drops_checkout_link',
    {
      description:
        'Build a link that opens the store with items already in the cart (Shopify cart permalink, WooCommerce or BigCommerce add-to-cart URL). The person opens it; nothing is bought. Without a supported platform it returns the product page.',
      inputSchema: z.object({ url: z.string().url(), platform, items, straightToCheckout: z.boolean().optional(), discountCode: z.string().max(40).optional() }),
      annotations: { readOnlyHint: true },
    },
    async ({ url, platform: p, items: list, straightToCheckout, discountCode }) =>
      guard(async () => {
        try {
          return buildCheckoutLink(p, url, list, { ...(straightToCheckout === undefined ? {} : { straightToCheckout }), ...(discountCode ? { discountCode } : {}) }) ?? productPageLink(p, url);
        } catch (error) {
          throw new DropInputError((error as Error).message);
        }
      }),
  );

  return server;
}

export function depsFromEnv(env: NodeJS.ProcessEnv = process.env): ServerDeps {
  const dataDir = env['PLUGIN_DATA'] || join(homedir(), '.kontour', 'drops');
  const fixedNow = env['DROPS_TEST_NOW'] ? Date.parse(env['DROPS_TEST_NOW']) : null;
  const now = fixedNow !== null && Number.isFinite(fixedNow) ? () => fixedNow : Date.now;
  const loopback = (env['DROPS_TEST_LOOPBACK_ORIGINS'] ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  return {
    store: new DropStore(dataDir, now),
    fetcher: forageFetcher({ userAgent: USER_AGENT, ...(loopback.length ? { testOnlyAllowedLoopbackOrigins: loopback, respectRobots: false, minDelayMs: 1000 } : {}) }),
    now,
    agentSlug: env['DROPS_AGENT_SLUG'] || 'drops',
  };
}

export async function main(): Promise<void> {
  const server = createServer(depsFromEnv());
  await server.connect(new StdioServerTransport());
}
