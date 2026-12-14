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
  return { plugin: 'drops', execution: permissions.external ? { agentConnectionId: 'codex' } : undefined, toolsConfig: { mcpServers: [server],
    unattendedAutoApprove: permissions.scheduled ? ['get', 'check', 'plan'].map((name) => `${server}_drops_${name}`) : [],
  } };
}

export const bridgeCalls: {url: string; body: unknown}[] = [];
export async function authenticatedFetch(url: string, init: RequestInit) {
  bridgeCalls.push({url, body: JSON.parse(String(init.body))});
  return Response.json({success:true, data:{structuredContent:{result:[]}}});
}
