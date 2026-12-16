export function createJob(apiBase: string, body: Record<string, unknown>): Promise<{ name?: string }>;
export function listJobs(apiBase: string): Promise<Array<{
  name: string;
  displayName?: string;
  agent?: string;
  prompt: string;
  schedule?: Record<string, unknown>;
  enabled?: boolean;
  lastSuccessAt?: string;
  lastRun?: string;
  consecutiveFailures?: number;
  unattendedPrincipal?: { jobId: string };
  ownerNeeded?: string;
  monitor?: unknown;
  eventTrigger?: unknown;
  target?: { kind: string; agent?: string; workspace?: unknown };
  projectId?: string;
  provider?: string;
}>>;
export function deleteJob(apiBase: string, name: string): Promise<unknown>;
export function getAgent(apiBase: string, slug: string): Promise<{
  plugin?: string;
  execution?: { agentConnectionId?: string };
  toolsConfig?: { mcpServers?: string[]; unattendedAutoApprove?: string[] };
}>;
export function authenticatedFetch(url: string, init: RequestInit): Promise<Response>;

export function getSchedulerStatus(apiBase: string): Promise<{ providers: Record<string, { running: boolean; healthy?: boolean; lastTickAt?: string | null }> }>;
export function getJobLogs(apiBase: string, name: string, options: {providerId: string}): Promise<Array<{
  jobId?: string; manual?: boolean; scheduledFor?: string; startedAt: string; completedAt?: string;
  success: boolean; state?: string; skipped?: string;
}>>;

// Optional on hosts predating the scheduler rehearsal helpers.
export function scheduleRehearsal(apiBase: string, input: {
  attempt: string; prompt: string; agent: string; displayName: string; timeMs: number; dedicated: boolean;
}): Promise<{name:string;jobId:string}>;
export function observeRehearsal(apiBase: string, handle: {name:string;jobId:string},
  verify: (row: Awaited<ReturnType<typeof getJobLogs>>[number]) => Promise<boolean>
): Promise<'pending'|'failed'|'unverified'|'verified'>;
