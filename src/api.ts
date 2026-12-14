import { callTool } from '@kontourai/station-sdk';
import { createJob, deleteJob, getAgent, listJobs } from '@kontourai/station-sdk/client';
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
  inspect(url: string, timeZone?: string, manual?: boolean): Promise<InspectReport | BlockedRead>;
  add(input: AddInput): Promise<{ drop: Drop }>;
  remove(id: string): Promise<{ removed: boolean }>;
  check(id: string): Promise<{ blocked: true; message: string } | { changes: { kind: string; note: string }[] }>;
  readiness(id: string, item: string, state: ReadinessState): Promise<Drop>;
  plan(id: string): Promise<{ jobs: PlannedJob[] }>;
  schedule(jobs: PlannedJob[]): Promise<number>;
}

// A Station model reload can interrupt the first pane read. The SDK
// exposes only the HTTP status text. Retry local reads once, never writes.
async function readStore<T>(name: 'drops_list' | 'drops_get', args?: Record<string, unknown>): Promise<T> {
  try {
    return await tool<T>(name, args);
  } catch (error) {
    if (!(error instanceof Error) || error.message !== 'Tool call failed: Conflict') throw error;
    await new Promise((resolve) => setTimeout(resolve, 300));
    return tool<T>(name, args);
  }
}

async function tool<T>(name: string, args: Record<string, unknown> = {}): Promise<T> {
  let result: unknown;
  try {
    result = await callTool(AGENT_ID, `${TOOL_PREFIX}${name}`, args);
  } catch (error) {
    if (error instanceof Error && error.message === 'Tool call failed: Not Found') {
      throw new Error('Drops tools are unavailable. Check that Drops is installed and its agent uses the Station engine with a model connection.');
    }
    throw error;
  }
  // Drops answers bad input with {refused, message}; plain text is anything unexpected.
  if (typeof result === 'string') throw new Error(result);
  if (result && typeof result === 'object' && (result as { refused?: unknown }).refused === true) {
    throw new Error(String((result as { message?: unknown }).message ?? 'Refused'));
  }
  return result as T;
}

type StationJob = Awaited<ReturnType<typeof listJobs>>[number];

function matches(job: StationJob, plan: PlannedJob) {
  return job.name === plan.name && job.agent === plan.agent && job.prompt === plan.prompt &&
    job.displayName === plan.displayName && !job.target && !job.projectId &&
    job.enabled !== false && !job.ownerNeeded && !job.monitor && !job.eventTrigger &&
    (!job.provider || job.provider === 'built-in') &&
    job.schedule?.kind === plan.schedule.kind &&
    (plan.schedule.kind === 'at'
      ? job.schedule?.timeMs === plan.schedule.timeMs && job.schedule?.deleteAfterRun === plan.schedule.deleteAfterRun
      : plan.schedule.kind === 'every' && job.schedule?.everyMs === plan.schedule.everyMs);
}

export function stationApi(apiBase: string): DropsApi {
  const plan = (id: string) => tool<{ jobs: PlannedJob[] }>('drops_plan', { id });
  return {
    list: () => readStore('drops_list'),
    get: (id) => readStore('drops_get', { id }),
    inspect: (url, timeZone, manual) => tool('drops_inspect', { url, timeZone, ...(manual ? { page: {} } : {}) }),
    add: (input) => tool('drops_add', { ...input }),
    async remove(id) {
      const { jobs } = await plan(id);
      const existing = await listJobs(apiBase);
      for (const plan of jobs) {
        if (existing.some((job) => matches(job, plan))) await deleteJob(apiBase, plan.name);
      }
      return tool('drops_remove', { id });
    },
    check: (id) => tool('drops_check', { id }),
    readiness: (id, item, state) => tool('drops_readiness', { id, item, state }),
    plan,
    async schedule(jobs) {
      const agent = await getAgent(apiBase, AGENT_ID);
      const approved = agent.toolsConfig?.unattendedAutoApprove ?? [];
      const required = ['get', 'check', 'plan'].map((name) => `${TOOL_PREFIX}drops_${name}`);
      if (agent.plugin !== 'drops' || !required.every((name) => approved.includes(name))) {
        throw new Error('A Station operator must approve scheduled checks first. See Scheduled checks in the Drops README.');
      }
      const existing = await listJobs(apiBase);
      let confirmed = 0;
      for (const job of jobs) {
        try {
          const found = existing.find((j) => j.name === job.name);
          if (found) {
            if (!matches(found, job)) {
              throw new Error(`Review “${job.displayName}” in Automations before scheduling again.`);
            }
          } else {
            await createJob(apiBase, { ...job, notifyStart: false });
          }
          confirmed += 1;
        } catch (error) {
          throw new Error(`${confirmed} of ${jobs.length} steps confirmed. ${(error as Error).message}`);
        }
      }
      return confirmed;
    },
  };
}
