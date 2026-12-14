import type { Drop, ReadinessState } from '../packages/core/src/types.js';

export const PHASES = ['Watch', 'Prepare', 'Waiting room', 'In line', 'Your turn', 'Done'] as const;

/** Which of {@link PHASES} a drop is in. */
export function phaseIndex(status: Drop['status'], msUntilOpen: number | null): number {
  switch (status) {
    case 'in-queue':
      return 3;
    case 'live':
    case 'your-turn':
    case 'checkout':
      return 4;
    case 'done':
    case 'missed':
    case 'cancelled':
      return 5;
    default:
      if (msUntilOpen === null) return 0;
      if (msUntilOpen <= 30 * 60_000) return 2;
      if (msUntilOpen <= 24 * 3600_000) return 1;
      return 0;
  }
}

/** `2d 03h`, `04:12:09`, or `Open` once the time has passed. */
export function countdown(ms: number | null): string {
  if (ms === null) return '—';
  if (ms <= 0) return 'Open';
  const s = Math.floor(ms / 1000);
  const days = Math.floor(s / 86400);
  const pad = (n: number) => String(n).padStart(2, '0');
  if (days >= 1) return `${days}d ${pad(Math.floor((s % 86400) / 3600))}h`;
  return `${pad(Math.floor(s / 3600))}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`;
}

/** Wall time in the viewer's zone, with the announcement zone when it differs. */
export function whenLabel(iso: string | null, announcedZone: string | null): string {
  if (!iso) return 'No time announced';
  const ms = Date.parse(iso);
  const mine = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' }).format(ms);
  if (!announcedZone || announcedZone === Intl.DateTimeFormat().resolvedOptions().timeZone) return mine;
  const theirs = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZone: announcedZone, timeZoneName: 'short' }).format(ms);
  return `${mine} · ${theirs}`;
}

export const NEXT_STATE: Record<ReadinessState, ReadinessState> = { unknown: 'ready', ready: 'check', check: 'later', later: 'unknown' };

export const KIND_LABEL = { 'timed-queue': 'Queue at a set time', registered: 'Registered presale', restock: 'Restock' } as const;

export function money(minor: number | null, currency: string | null): string | null {
  if (minor === null) return null;
  try {
    return new Intl.NumberFormat(undefined, { style: 'currency', currency: currency ?? 'USD' }).format(minor / 100);
  } catch {
    return (minor / 100).toFixed(2);
  }
}

export function stockLabel(available: boolean | null): string {
  return available === null ? 'Stock unknown' : available ? 'In stock' : 'Out of stock';
}
