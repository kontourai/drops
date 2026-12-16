export const jobs: { apiBase: string; body: Record<string, unknown> }[] = [];
export async function createJob(apiBase: string, body: Record<string, unknown>) {
  jobs.push({ apiBase, body });
  return { name: String(body['name']) };
}
export async function listJobs(apiBase: string) {
  return jobs.filter((job) => job.apiBase === apiBase).map((job) => job.body);
}
export async function deleteJob(apiBase: string, name: string) {
  const index = jobs.findIndex((job) => job.apiBase === apiBase && job.body.name === name);
  if (index < 0) throw new Error('No such job');
  jobs.splice(index, 1);
}

export const permissions = { scheduled: true, external: false };
export async function getAgent() {
  const server = 'agent-plugin-ee4b22c88ecfb78ecd25849a';
  return {
    plugin: 'drops',
    execution: permissions.external ? { agentConnectionId: 'codex' } : undefined,
    toolsConfig: {
      mcpServers: [server],
      unattendedAutoApprove: permissions.scheduled ? ['get', 'check', 'plan'].map((name) => `${server}_drops_${name}`) : [],
    },
  };
}

export const bridgeCalls: { url: string; body: unknown }[] = [];
export const alerts: Array<{
  id: string;
  status: string;
  source: string;
  scheduledAt?: string;
  metadata: { dedupeTag: string };
  deliveredAt?: string;
}> = [];
export async function authenticatedFetch(url: string, init: RequestInit) {
  if (url.includes('/notifications')) {
    if (init.method === 'GET') return Response.json({ success: true, data: alerts });
    if (init.method === 'DELETE') {
      const row = alerts.find((a) => url.endsWith('/' + a.id));
      if (row) row.status = 'dismissed';
      return Response.json({ success: !!row });
    }
    const body = JSON.parse(String(init.body));
    const tag = 'api:' + body.dedupeTag;
    const row = alerts.find((a) => a.metadata.dedupeTag === tag) ?? {
      id: String(alerts.length + 1),
      status: body.scheduledAt ? 'pending' : 'delivered',
      source: 'api',
      scheduledAt: body.scheduledAt,
      category: body.category,
      metadata: { ...body.metadata, dedupeTag: tag },
      deliveredAt: body.scheduledAt ? undefined : new Date().toISOString(),
    };
    if (!alerts.includes(row)) alerts.push(row);
    return Response.json({ success: true, data: row });
  }
  bridgeCalls.push({ url, body: JSON.parse(String(init.body)) });
  return Response.json({ success: true, data: { structuredContent: { result: [] } } });
}

export const scheduler = { running: true, healthy: true };
export const receipts: Record<string, unknown>[] = [];
export async function getSchedulerStatus() {
  return { providers: { 'built-in': scheduler } };
}
export async function getJobLogs() {
  return receipts;
}

export const scheduleRehearsal = undefined;
export const observeRehearsal = undefined;
