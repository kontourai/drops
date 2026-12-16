import { hasAlert, notices, removeAlert, scheduleAlert, testAlert, testSent } from './alerts.js';
import * as schedulerClient from '@kontourai/station-sdk/client';
import { callTool } from '@kontourai/station-sdk';
import {
  authenticatedFetch,
  createJob,
  deleteJob,
  getAgent,
  getJobLogs,
  getSchedulerStatus,
  listJobs,
} from '@kontourai/station-sdk/client';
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

export type Preferences = Pick<Drop, 'wallet' | 'maintain' | 'reminders' | 'alerts'> & { opensAt?: string };
export interface ScheduleReport {
  confirmed: number;
  total: number;
  external: boolean;
  permissions?: boolean;
  healthy?: boolean;
  checked?: number;
  outcomes?: Array<{ at: number; worked: boolean; failed: boolean }>;
  alertSent?: boolean;
  missingAlerts?: number;
  conflicts?: string[];
  activeTimes?: number[];
  probe?: 'waiting' | 'failed' | 'verified' | 'unverified';
}

export interface AddInput extends Preferences {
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
  schedule(jobs: PlannedJob[], drop?: Drop): Promise<number>;
  scheduled?(id: string, watch?: Drop): Promise<ScheduleReport>;
  rehearse?(id: string): Promise<void>;
  acknowledge?(id: string, token: string): Promise<Drop>;
  edit?(drop: Drop, preferences: Preferences): Promise<void>;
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
  return (
    job.agent === plan.agent &&
    job.prompt === plan.prompt &&
    target &&
    !job.projectId &&
    job.enabled !== false &&
    !job.ownerNeeded &&
    !job.monitor &&
    !job.eventTrigger &&
    (!job.provider || job.provider === 'built-in') &&
    job.schedule?.kind === plan.schedule.kind &&
    (plan.schedule.kind === 'at'
      ? job.schedule?.timeMs === plan.schedule.timeMs && job.schedule?.deleteAfterRun === plan.schedule.deleteAfterRun
      : plan.schedule.kind === 'every' && job.schedule?.everyMs === plan.schedule.everyMs)
  );
}

// A date suffix is part of a timed occurrence, never part of a watch id.
// Older releases and manually dated jobs have different slugs. Editing the
// text or target is a conflict, never a reason to create a second job.
function candidates(existing: StationJob[], plan: PlannedJob) {
  const parts = /^(drops-.+)-[a-z0-9]+-(t-(?:\d+[mh]?|0))$/.exec(plan.name);
  return existing.filter(
    (job) =>
      job.name === plan.name ||
      Boolean(
        parts &&
          job.name.startsWith(parts[1] + '-') &&
          job.name.endsWith('-' + parts[2]) &&
          job.schedule?.kind === 'at' &&
          job.schedule.timeMs === plan.schedule.timeMs,
      ),
  );
}

function approved(tools: readonly string[] = []) {
  return ['get', 'check', 'plan'].every((name) => tools.includes(TOOL_PREFIX + 'drops_' + name));
}

async function probeState(apiBase: string, drop: Drop, jobs: StationJob[]): Promise<ScheduleReport['probe']> {
  const r = drop.rehearsal;
  if (!r) return;
  const job = jobs.find((j) => j.name === 'rehearsal-' + r.token.slice(6));
  const jobId = job?.unattendedPrincipal?.jobId;
  if (!job || !jobId || job.agent !== AGENT_ID || job.schedule?.timeMs !== r.started + 5000 || !job.prompt.includes(r.token))
    return 'unverified';
  if (job.consecutiveFailures) return 'failed';
  if (!job.lastSuccessAt) return Date.now() < r.started + 300000 ? 'waiting' : 'unverified';
  if (!r.result) return 'unverified';
  const at = Date.parse(r.result.at);
  const verify = async (run: Awaited<ReturnType<typeof getJobLogs>>[number]) =>
    Boolean(run.manual === false && run.completedAt && Date.parse(run.startedAt) <= at && at <= Date.parse(run.completedAt));
  if (typeof schedulerClient.observeRehearsal === 'function') {
    const state = await schedulerClient.observeRehearsal(apiBase, { name: job.name, jobId }, verify);
    return state === 'pending' ? 'waiting' : state;
  }
  const logs = await getJobLogs(apiBase, job.name, { providerId: 'built-in' });
  const runs = logs.filter((row) => row.jobId === jobId && row.manual === false);
  const run = runs[0];
  return runs.length === 1 && run.success && !run.skipped && (!run.state || run.state === 'completed') && (await verify(run))
    ? 'verified'
    : 'unverified';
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
    const run = () =>
      agent.execution?.agentConnectionId ? bridge(apiBase, name, args) : callTool(AGENT_ID, TOOL_PREFIX + name, args);
    let result: unknown;
    try {
      result = await run();
    } catch (error) {
      if (
        !['drops_get', 'drops_list'].includes(name) ||
        !(error instanceof Error) ||
        error.message !== 'Tool call failed: Conflict'
      )
        throw error;
      await new Promise((resolve) => setTimeout(resolve, 300));
      result = await run();
    }
    return unwrap<T>(result);
  }

  const plan = (id: string) => tool<{ jobs: PlannedJob[] }>('drops_plan', { id });
  async function removeStep(job: StationJob, name: string) {
    const jobId = job.unattendedPrincipal?.jobId;
    if (jobId) await removeAlert(apiBase, name, jobId);
    await deleteJob(apiBase, job.name);
  }

  const api: DropsApi = {
    list: () => tool('drops_list'),
    get: (id) => tool('drops_get', { id }),
    inspect: (url, timeZone, manual) => tool('drops_inspect', { url, timeZone, ...(manual ? { page: {} } : {}) }),
    add: (input) => tool('drops_add', { ...input }),
    async remove(id) {
      const external = Boolean((await agentConfig()).execution?.agentConnectionId);
      const { jobs } = await plan(id);
      const existing = await listJobs(apiBase);
      for (const plan of jobs) {
        const found = candidates(existing, plan);
        if (found.length === 1 && matches(found[0], plan, external)) await removeStep(found[0], plan.name);
        else if (!found.length) await removeAlert(apiBase, plan.name);
      }
      return tool('drops_remove', { id });
    },
    check: (id) => tool('drops_check', { id }),
    readiness: (id, item, state) => tool('drops_readiness', { id, item, state }),
    plan,
    async scheduled(id, watch) {
      const [{ jobs }, existing, agent, status] = await Promise.all([
        plan(id),
        listJobs(apiBase),
        agentConfig(),
        getSchedulerStatus(apiBase).catch(() => null),
      ]);
      const external = Boolean(agent.execution?.agentConnectionId);
      const builtin = status?.providers['built-in'];
      const conflicts: string[] = [];
      const activeTimes: number[] = [];
      const alerts = watch?.alerts || watch?.rehearsal ? await notices(apiBase).catch(() => []) : [];
      let missingAlerts = 0;
      let confirmed = 0;
      for (const job of jobs) {
        const found = candidates(existing, job);
        if (found.length === 1 && matches(found[0], job, external)) {
          confirmed++;
          if (job.schedule.kind === 'at') {
            const time = Number(job.schedule.timeMs);
            activeTimes.push(time);
            if (
              watch?.alerts &&
              watch.triggers.some((t) => t.atMs === time && t.purpose !== 'watch') &&
              !hasAlert(alerts, job.name, found[0].unattendedPrincipal?.jobId ?? '', time)
            )
              missingAlerts++;
          }
        } else if (found.length) conflicts.push(job.displayName);
      }
      const lastRuns =
        watch &&
        existing.filter(
          (j) =>
            j.name.startsWith('drops-' + id + '-') &&
            j.agent === AGENT_ID &&
            j.schedule?.kind === 'at' &&
            watch.triggers.some((t) => t.atMs === j.schedule?.timeMs && t.atMs <= Date.now()),
        );
      const outcomes = lastRuns?.map((job) => ({
        at: Number(job.schedule?.timeMs),
        worked: Boolean(job.lastSuccessAt && !job.consecutiveFailures),
        failed: Boolean(job.consecutiveFailures),
      }));
      const probe = watch?.rehearsal
        ? await probeState(apiBase, watch, existing).catch(() => 'unverified' as const)
        : undefined;
      return {
        external,
        total: jobs.length,
        confirmed,
        activeTimes,
        conflicts,
        probe,
        missingAlerts,
        outcomes,
        alertSent: watch?.rehearsal && testSent(alerts, watch.rehearsal.token),
        permissions: approved(agent.toolsConfig?.unattendedAutoApprove),
        healthy: builtin ? builtin.running && builtin.healthy !== false : undefined,
        checked: Date.now(),
      };
    },
    async rehearse(id) {
      const agent = await agentConfig();
      if (!approved(agent.toolsConfig?.unattendedAutoApprove))
        throw new Error('Approve scheduled checks in Station before rehearsing.');
      const status = (await getSchedulerStatus(apiBase)).providers['built-in'];
      if (!status?.running || status.healthy === false) throw new Error('Start the Station scheduler and try again.');
      const { job, token } = await tool<{ job: PlannedJob; token: string }>('drops_rehearse', { id });
      if (typeof schedulerClient.scheduleRehearsal === 'function') {
        await schedulerClient.scheduleRehearsal(apiBase, {
          attempt: job.name.slice('rehearsal-'.length),
          agent: AGENT_ID,
          displayName: job.displayName,
          prompt: job.prompt,
          timeMs: Number(job.schedule.timeMs),
          dedicated: Boolean(agent.execution?.agentConnectionId),
        });
      } else {
        await api.schedule([job]);
      }
      await testAlert(apiBase, token);
    },
    acknowledge: (id, acknowledge) => tool('drops_rehearse', { id, acknowledge }),
    async edit(drop, preferences) {
      const current = await api.get(drop.id);
      if (current.updatedAt !== drop.updatedAt) throw new Error('Your watch changed. Refresh it before editing.');
      if (preferences.opensAt && !(Date.parse(preferences.opensAt) > Date.now()))
        throw new Error('Choose a future opening time.');
      const before = (await plan(drop.id)).jobs;
      const agent = await agentConfig();
      const external = Boolean(agent.execution?.agentConnectionId);
      if (!approved(agent.toolsConfig?.unattendedAutoApprove))
        throw new Error('Approve scheduled checks before editing the plan.');
      const existing = await listJobs(apiBase);
      for (const job of before) {
        const found = candidates(existing, job);
        if (found.length && (found.length !== 1 || !matches(found[0], job, external))) {
          throw new Error('Review conflicting steps in Automations before editing this plan.');
        }
      }
      const updated = await tool<Drop>('drops_update', {
        id: drop.id,
        ...preferences,
        ...(preferences.opensAt ? { status: 'scheduled' } : {}),
      });
      const after = (await plan(updated.id)).jobs;
      // Verify replacements first. If creation fails, retain the earlier reminders.
      if (after.length) {
        try {
          await api.schedule(after, updated);
        } catch (error) {
          throw new Error(
            `Plan saved. Check Automations for earlier reminders before retrying. ${(error as Error).message}`,
          );
        }
      }
      for (const job of before) {
        if (after.some((p) => p.name === job.name)) continue;
        const found = candidates(await listJobs(apiBase), job);
        if (found.length === 1 && matches(found[0], job, external)) await removeStep(found[0], job.name);
        else if (!found.length) await removeAlert(apiBase, job.name);
      }
    },
    async schedule(jobs, drop) {
      const agent = await agentConfig();
      const external = Boolean(agent.execution?.agentConnectionId);
      if (!approved(agent.toolsConfig?.unattendedAutoApprove)) {
        throw new Error('A Station operator must approve scheduled checks first. See Scheduled checks in the Drops README.');
      }
      const existing = await listJobs(apiBase);
      let confirmed = 0;
      for (const job of jobs) {
        try {
          const found = candidates(existing, job);
          if (found.length) {
            if (found.length !== 1 || !matches(found[0], job, external)) {
              throw new Error(`Review “${job.displayName}” in Automations before scheduling again.`);
            }
          } else {
            await createJob(apiBase, {
              ...job,
              notifyStart: false,
              ...(job.schedule ? { requestKey: job.name } : {}),
              ...(external ? { target: { kind: 'dedicated', agent: AGENT_ID } } : {}),
            });
          }
          confirmed += 1;
        } catch (error) {
          throw new Error(`${confirmed} of ${jobs.length} steps confirmed. ${(error as Error).message}`);
        }
      }
      const saved = await listJobs(apiBase);
      const alerts = drop?.alerts ? await notices(apiBase) : [];
      for (const job of jobs) {
        const found = candidates(saved, job);
        if (found.length !== 1 || !matches(found[0], job, external))
          throw new Error('Station could not confirm the saved steps. Refresh before retrying.');
        if (drop && job.schedule.kind === 'at') {
          const jobId = found[0].unattendedPrincipal?.jobId;
          if (drop.alerts && !jobId) throw new Error('Update Station to schedule named alerts.');
          if (drop.alerts && jobId && !hasAlert(alerts, job.name, jobId, Number(job.schedule.timeMs)))
            await scheduleAlert(apiBase, drop, job, jobId);
          if (drop.alerts === false && jobId) await removeAlert(apiBase, job.name, jobId);
        }
      }
      return confirmed;
    },
  };
  return api;
}
