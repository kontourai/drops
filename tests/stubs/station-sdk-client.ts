export const jobs: { apiBase: string; body: Record<string, unknown> }[] = [];
export async function createJob(apiBase: string, body: Record<string, unknown>) {
  jobs.push({ apiBase, body });
  return { name: String(body['name']) };
}
