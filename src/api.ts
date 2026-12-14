import { callTool } from '@kontourai/station-sdk';
import { authenticatedFetch, createJob, deleteJob, getAgent, listJobs } from '@kontourai/station-sdk/client';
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
  scheduled?(id: string): Promise<{ confirmed: number; total: number; external: boolean }>;
}

// External engines have no Station runtime at /agents/:slug/tools. Use
// Station's MCP UI bridge for this plugin's own tools. Decide the transport
// before invocation so a write is never replayed after an ambiguous failure.
async function bridge(apiBase: string, name: string, args: Record<string, unknown>): Promise<unknown> {
  const response = await authenticatedFetch(apiBase + '/integrations/' + TOOL_PREFIX.slice(0, -1) + '/ui/call', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ tool: name, arguments: args }),
  });
  const { success, data, error } = await response.json();
  if (!response.ok || !success || data?.isError || data?.structuredContent?.result === undefined) {
    throw new Error(typeof error === 'string' ? error : 'Station could not run the Drops tool.');
  }
  return data.structuredContent.result;
}

function unwrap<T>(result: unknown): T {
  // Drops answers bad input with {refused, message}; plain text is anything unexpected.
  if (typeof result === 'string') throw new Error(result);
  if (result && typeof result === 'object' && (result as { refused?: unknown }).refused === true) {
    throw new Error(String((result as { message?: unknown }).message ?? 'Refused'));
  }
  return result as T;
}

type StationJob = Awaited<ReturnType<typeof listJobs>>[number];

function matches(job: StationJob, plan: PlannedJob, external: boolean) {
  const target = external
    ? job.target?.kind === 'dedicated' && job.target.agent === AGENT_ID && !job.target.workspace
    : !job.target;
  return job.name === plan.name && job.agent === plan.agent && job.prompt === plan.prompt &&
    job.displayName === plan.displayName && target && !job.projectId &&
    job.enabled !== false && !job.ownerNeeded && !job.monitor && !job.eventTrigger &&
    (!job.provider || job.provider === 'built-in') &&
    job.schedule?.kind === plan.schedule.kind &&
    (plan.schedule.kind === 'at'
      ? job.schedule?.timeMs === plan.schedule.timeMs && job.schedule?.deleteAfterRun === plan.schedule.deleteAfterRun
      : plan.schedule.kind === 'every' && job.schedule?.everyMs === plan.schedule.everyMs);
}

export function stationApi(apiBase: string): DropsApi {
  const agentConfig = async () => {
    const agent = await getAgent(apiBase, AGENT_ID);
    if (agent.plugin !== 'drops' || !agent.toolsConfig?.mcpServers?.includes(TOOL_PREFIX.slice(0, -1))) {
      throw new Error('Check the Drops installation and its tool server in Station.');
    }
    return agent;
  };

  async function tool<T>(name: string, args: Record<string, unknown> = {}): Promise<T> {
    const agent = await agentConfig();
    const run = () => agent.execution?.agentConnectionId
      ? bridge(apiBase, name, args)
      : callTool(AGENT_ID, TOOL_PREFIX + name, args);
    let result: unknown;
    try {
      result = await run();
    } catch (error) {
      if (!['drops_get', 'drops_list'].includes(name) || !(error instanceof Error) || error.message !== 'Tool call failed: Conflict') throw error;
      await new Promise((resolve) => setTimeout(resolve, 300));
      result = await run();
    }
    return unwrap<T>(result);
  }

  const plan = (id: string) => tool<{ jobs: PlannedJob[] }>('drops_plan', { id });
  return {
    list: () => tool('drops_list'),
    get: (id) => tool('drops_get', { id }),
    inspect: (url, timeZone, manual) => tool('drops_inspect', { url, timeZone, ...(manual ? { page: {} } : {}) }),
    add: (input) => tool('drops_add', { ...input }),
    async remove(id) {
      const external = Boolean((await agentConfig()).execution?.agentConnectionId);
      const { jobs } = await plan(id);
      const existing = await listJobs(apiBase);
      for (const plan of jobs) {
        if (existing.some((job) => matches(job, plan, external))) await deleteJob(apiBase, plan.name);
      }
      return tool('drops_remove', { id });
    },
    check: (id) => tool('drops_check', { id }),
    readiness: (id, item, state) => tool('drops_readiness', { id, item, state }),
    plan,
    async scheduled(id) {
      const [{ jobs }, existing, agent] = await Promise.all([plan(id), listJobs(apiBase), agentConfig()]);
      const external = Boolean(agent.execution?.agentConnectionId);
      return { external, total: jobs.length, confirmed: jobs.filter((job) => existing.some((j) => matches(j, job, external))).length };
    },
    async schedule(jobs) {
      const agent = await agentConfig();
      const external = Boolean(agent.execution?.agentConnectionId);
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
            if (!matches(found, job, external)) {
              throw new Error(`Review “${job.displayName}” in Automations before scheduling again.`);
            }
          } else {
            await createJob(apiBase, {
              ...job, notifyStart: false,
              ...(external ? { target: { kind: 'dedicated', agent: AGENT_ID } } : {}),
            });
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
