import { authenticatedFetch } from '@kontourai/station-sdk/client';
import type { Drop } from '../packages/core/src/types.js';
import type { PlannedJob } from './api.js';

interface Notice {
  id: string;
  status: string;
  source: string;
  category: string;
  scheduledAt?: string;
  deliveredAt?: string;
  metadata?: { dedupeTag?: string; dropsStep?: string };
}

async function request<T>(base: string, suffix: string, method = 'GET', data?: unknown): Promise<T> {
  const response = await authenticatedFetch(base + '/notifications' + suffix, {
    method,
    headers: { 'Content-Type': 'application/json' },
    ...(data ? { body: JSON.stringify(data) } : {}),
  });
  const result = await response.json();
  if (!response.ok || !result.success) throw new Error('Station could not confirm the alert. Check notification access.');
  return result.data;
}

export function notices(base: string) {
  return request<Notice[]>(base, '?category=drops-reminder&category=drops-test');
}

function find(rows: Notice[], key: string) {
  return rows.find((row) => row.source === 'api' && row.metadata?.dedupeTag === 'api:drops-' + key);
}

export function testSent(rows: Notice[], token: string) {
  return Boolean(find(rows, token)?.deliveredAt);
}

export async function testAlert(base: string, token: string) {
  const result = await request<Notice>(base, '', 'POST', {
    category: 'drops-test',
    dedupeTag: 'drops-' + token,
    title: 'Drops · Test alert',
    body: 'Open Drops and confirm you received this test. No purchase was made.',
    ttl: 3600000,
  });
  if (!result?.deliveredAt) throw new Error('Station has not confirmed the test alert. Check notifications.');
}

// Restoring a missing job gives it a new principal. Reuse any pending
// alert for the same occurrence, even if it predates that principal.
function pending(rows: Notice[], name: string, jobId?: string) {
  return rows.filter(
    (n) =>
      n.source === 'api' &&
      n.category === 'drops-reminder' &&
      n.status === 'pending' &&
      n.metadata?.dedupeTag?.startsWith('api:drops-') &&
      (n.metadata.dropsStep === name || (jobId && n.metadata.dedupeTag === 'api:drops-' + jobId)),
  );
}

export function hasAlert(rows: Notice[], name: string, jobId: string, timeMs: number) {
  const found = pending(rows, name, jobId);
  return found.length === 1 && Date.parse(found[0].scheduledAt ?? '') === timeMs;
}

export async function removeAlert(base: string, name: string, jobId?: string) {
  for (const row of pending(await notices(base), name, jobId)) {
    await request(base, '/' + encodeURIComponent(row.id), 'DELETE');
  }
}

export async function scheduleAlert(base: string, drop: Drop, job: PlannedJob, jobId: string) {
  const time = Number(job.schedule.timeMs);
  const step = drop.triggers.find((t) => t.atMs === time);
  if (!step || step.purpose === 'watch' || time <= Date.now()) return;
  const body =
    step.purpose === 'confirm-queue'
      ? 'Release time. Open Drops for the stock or queue result.'
      : step.purpose === 'open-session'
        ? 'Open the product page once. Keep your waiting-room tab if you have one.'
        : 'Check sign-in and payment before the release.';
  const saved = await request<Notice>(base, '', 'POST', {
    category: 'drops-reminder',
    dedupeTag: `drops-${jobId}-${drop.alertRevision ?? 0}`,
    scheduledAt: new Date(time).toISOString(),
    ttl: 1800000,
    title: 'Drops · ' + drop.name,
    body,
    metadata: { dropsStep: job.name },
  });
  if (!hasAlert([saved], job.name, jobId, time))
    throw new Error('Check the reminder in Station notifications. Its time could not be verified.');
}
