import { callTool } from '@kontourai/station-sdk';
import { createJob } from '@kontourai/station-sdk/client';
import type { CartItem, Drop, DropKind, NotifyChannel, ReadinessState } from '../packages/core/src/types.js';
import type { BlockedRead, InspectReport } from '../packages/core/src/inspect.js';

/** The plugin's agent as chat hooks name it: `<plugin>:<agent>`. */
export const AGENT = 'drops:drops';
/** The same agent's clean id, which the tool route (`callTool`) takes. */
export const AGENT_ID = 'drops';
/** Station names a plugin MCP server `agent-plugin-<sha256(plugin \0 server)[:24]>`. */
export const TOOL_PREFIX = 'agent-plugin-ee4b22c88ecfb78ecd25849a_';

export interface DropBrief {
  id: string;
  name: string;
  retailer: string | null;
  kind: DropKind;
  status: Drop['status'];
  url: string;
  opensAt: string | null;
  opensLocal: string | null;
  minutesUntilOpen: number | null;
  ready: string;
  checkoutUrl: string | null;
  available: boolean | null;
}

export interface AddInput {
  url: string;
  kind: DropKind;
  name?: string;
  opensAt?: string;
  timeZone?: string;
  leadMinutes?: number;
  items?: CartItem[];
  notify?: NotifyChannel[];
  platform?: string;
  queueSystem?: string;
}

export interface PlannedJob {
  name: string;
  displayName: string;
  agent: string;
  schedule: Record<string, unknown>;
  prompt: string;
}

export interface DropsApi {
  list(): Promise<DropBrief[]>;
  get(id: string): Promise<Drop>;
  /** A report, or `blocked` when the store refuses servers (read it in the browser instead). */
  inspect(url: string, timeZone?: string): Promise<InspectReport | BlockedRead>;
  add(input: AddInput): Promise<{ drop: Drop }>;
  remove(id: string): Promise<{ removed: boolean }>;
  check(id: string): Promise<{ changes: { kind: string; note: string }[] }>;
  readiness(id: string, item: string, state: ReadinessState): Promise<Drop>;
  plan(id: string): Promise<{ jobs: PlannedJob[] }>;
  schedule(jobs: PlannedJob[]): Promise<number>;
}

async function tool<T>(name: string, args: Record<string, unknown> = {}): Promise<T> {
  const result = await callTool(AGENT_ID, `${TOOL_PREFIX}${name}`, args);
  // Drops answers bad input with {refused, message}; plain text is anything unexpected.
  if (typeof result === 'string') throw new Error(result);
  if (result && typeof result === 'object' && (result as { refused?: unknown }).refused === true) {
    throw new Error(String((result as { message?: unknown }).message ?? 'Refused'));
  }
  return result as T;
}

export function stationApi(apiBase: string): DropsApi {
  return {
    list: () => tool('drops_list'),
    get: (id) => tool('drops_get', { id }),
    inspect: (url, timeZone) => tool('drops_inspect', timeZone ? { url, timeZone } : { url }),
    add: (input) => tool('drops_add', { ...input }),
    remove: (id) => tool('drops_remove', { id }),
    check: (id) => tool('drops_check', { id }),
    readiness: (id, item, state) => tool('drops_readiness', { id, item, state }),
    plan: (id) => tool('drops_plan', { id }),
    async schedule(jobs) {
      let created = 0;
      for (const job of jobs) {
        await createJob(apiBase, { ...job, notifyStart: false });
        created += 1;
      }
      return created;
    },
  };
}
