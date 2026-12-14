export function createJob(apiBase: string, body: Record<string, unknown>): Promise<{ name?: string }>;
export function listJobs(apiBase: string): Promise<Array<{
  name: string;
  displayName?: string;
  agent?: string;
  prompt: string;
  schedule?: Record<string, unknown>;
  enabled?: boolean;
  ownerNeeded?: string;
  monitor?: unknown;
  eventTrigger?: unknown;
  target?: unknown;
  projectId?: string;
  provider?: string;
}>>;
export function deleteJob(apiBase: string, name: string): Promise<unknown>;
export function getAgent(apiBase: string, slug: string): Promise<{
  plugin?: string;
  toolsConfig?: { unattendedAutoApprove?: string[] };
}>;
