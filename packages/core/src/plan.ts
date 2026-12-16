import type { DropKind, Platform, QueueSystem, ReadinessItem, Trigger } from './types.js';

export const DEFAULT_LEAD_MINUTES = 10;

export function maintenanceChecks(opensAtMs: number | null, now: number): Trigger[] {
  if (!opensAtMs) return [];
  return [7, 3].flatMap(days => {
    const atMs = opensAtMs - days * 86400_000;
    return atMs > now ? [{ id: `t-${days * 24}h`, offsetMinutes: days * 1440, atMs, purpose: 'watch' as const, summary: 'Check for changes' }] : [];
  });
}

/**
 * The T-minus plan for a release that opens at `opensAtMs`. Triggers already
 * in the past at `now` are left out. A restock has no open time and no plan;
 * it is watched instead.
 */
export function planTriggers(opensAtMs: number | null, kind: DropKind, leadMinutes: number, now: number): Trigger[] {
  if (opensAtMs === null || kind === 'restock') return [];
  const lead = Math.min(Math.max(Math.round(leadMinutes), 1), 120);
  const preflight = Math.max(30, lead + 5);
  const steps: Omit<Trigger, 'atMs'>[] = [
    { id: 't-24h', offsetMinutes: 24 * 60, purpose: 'remind', summary: 'Reminder and readiness check' },
    { id: `t-${preflight}m`, offsetMinutes: preflight, purpose: 'preflight', summary: 'Pre-flight: sign-in, card, clock, network' },
    {
      id: `t-${lead}m`,
      offsetMinutes: lead,
      purpose: 'open-session',
      summary: kind === 'registered' ? 'Open the presale page and have your code ready' : 'Open the product page and check for a waiting room',
    },
    { id: 't-0', offsetMinutes: 0, purpose: 'confirm-queue', summary: 'Check availability or queue status' },
  ];
  return steps
    .map((s) => ({ ...s, atMs: opensAtMs - s.offsetMinutes * 60_000 }))
    .filter((t) => t.atMs > now)
    .sort((a, b) => a.atMs - b.atMs);
}

/** A starting checklist for this kind of release. States begin `unknown`. */
export function readinessTemplate(kind: DropKind, platform: Platform, queue: QueueSystem | null): ReadinessItem[] {
  const items: ReadinessItem[] = [
    { id: 'signed-in', label: 'Signed in to the store', state: 'unknown' },
    { id: 'address', label: 'Shipping address confirmed', state: 'unknown' },
    { id: 'card', label: 'Card verified with your bank', state: 'unknown', detail: 'A bank check at payment can cost a minute.' },
    { id: '2fa', label: '2FA device nearby', state: 'unknown' },
    { id: 'clock', label: 'Clock in sync', state: 'unknown' },
  ];
  if (kind === 'registered') {
    items.unshift({ id: 'registered', label: 'Registered for the presale', state: 'unknown' });
    items.push({ id: 'code', label: 'Presale code or invite on hand', state: 'unknown' });
  }
  if (kind !== 'restock') {
    items.push({
      id: 'session',
      label: queue ? 'Waiting room joined early' : 'Product page open',
      state: 'later',
      detail: queue && queue !== 'unknown' ? 'Arrivals before the open are put in random order.' : 'Opened at the T-minus step.',
    });
  }
  if (platform === 'shopify') {
    items.push({ id: 'shop-pay', label: 'Shop Pay or saved payment set up', state: 'unknown' });
  }
  return items;
}

/** How often a watch may look, by kind. Never faster than once a minute. */
export function pollIntervalMinutes(kind: DropKind, msUntilOpen: number | null): number {
  if (kind === 'restock') return 10;
  if (msUntilOpen === null) return 30;
  if (msUntilOpen < 3600_000) return 2;
  if (msUntilOpen < 86400_000) return 15;
  return 60;
}
