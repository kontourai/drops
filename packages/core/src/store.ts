import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { buildCheckoutLink, productPageLink } from './checkout.js';
import { DEFAULT_LEAD_MINUTES, maintenanceChecks, planTriggers, readinessTemplate } from './plan.js';
import { parseLocalOrInstant, resolveTimeZone } from './time.js';
import type {
  CartItem,
  Drop,
  DropCheckSummary,
  DropKind,
  DropStatus,
  NotifyChannel,
  Platform,
  QueueSystem,
  ReadinessState,
  TimelineEvent,
} from './types.js';

export interface DropInput {
  readonly reminders?: Drop['reminders'];
  readonly wallet?: Drop['wallet'];
  readonly maintain?: boolean;
  readonly alerts?: boolean;
  readonly url: string;
  readonly name?: string | null;
  readonly retailer?: string | null;
  readonly kind: DropKind;
  readonly platform?: Platform;
  readonly queueSystem?: QueueSystem | null;
  /** ISO instant, or `YYYY-MM-DDTHH:mm` read in `timeZone`. Null for a restock. */
  readonly opensAt?: string | null;
  readonly timeZone?: string | null;
  readonly leadMinutes?: number;
  readonly items?: readonly CartItem[];
  readonly notify?: readonly NotifyChannel[];
  readonly straightToCheckout?: boolean;
  readonly discountCode?: string;
}

export type DropPatch = Partial<DropInput> & { readonly status?: DropStatus };

const KINDS: readonly DropKind[] = ['timed-queue', 'registered', 'restock'];
const CHANNELS: readonly NotifyChannel[] = ['push', 'sound', 'inbox'];
const MAX_TIMELINE = 200;

export class DropInputError extends Error {}

function retailerFrom(url: string): string {
  const host = new URL(url).hostname.replace(/^www\./, '');
  return host;
}

function resolveOpensAt(input: Pick<DropInput, 'opensAt' | 'timeZone'>): number | null {
  if (input.opensAt === null || input.opensAt === undefined || input.opensAt === '') return null;
  const ms = parseLocalOrInstant(input.opensAt, input.timeZone ?? null);
  if (ms === null) throw new DropInputError(`Could not read the open time "${input.opensAt}". Use an ISO time like 2026-12-12T10:00 with a time zone.`);
  return ms;
}

function validate(input: DropInput): void {
  let url: URL;
  try {
    url = new URL(input.url);
  } catch {
    throw new DropInputError('The drop needs a valid page URL.');
  }
  if (!/^https?:$/.test(url.protocol)) throw new DropInputError('Only http and https pages can be watched.');
  if (!KINDS.includes(input.kind)) throw new DropInputError(`kind must be one of ${KINDS.join(', ')}.`);
  if (input.timeZone && !resolveTimeZone(input.timeZone)) throw new DropInputError(`Unknown time zone "${input.timeZone}".`);
  if (input.notify?.some((c) => !CHANNELS.includes(c))) throw new DropInputError(`notify channels are ${CHANNELS.join(', ')}.`);
}

/** Build a complete drop from input: checklist, T-minus plan and cart link included. */
export function materializeDrop(input: DropInput, now: number, base?: Drop): Drop {
  validate(input);
  const platform = input.platform ?? base?.platform ?? 'unknown';
  const queueSystem = input.queueSystem === undefined ? (base?.queueSystem ?? null) : input.queueSystem;
  const opensAtMs = input.kind === 'restock' ? null : resolveOpensAt(input);
  const leadMinutes = input.leadMinutes ?? base?.leadMinutes ?? DEFAULT_LEAD_MINUTES;
  const items = [...(input.items ?? base?.items ?? [])];
  let checkout = null;
  try {
    checkout = items.length ? buildCheckoutLink(platform, input.url, items, input) : null;
  } catch (error) {
    throw new DropInputError((error as Error).message);
  }
  checkout ??= platform === 'unknown' && items.length === 0 ? null : productPageLink(platform, input.url);
  const iso = new Date(now).toISOString();
  const keepReadiness = base && base.kind === input.kind && base.platform === platform;
  return {
    id: base?.id ?? `${(input.name ?? retailerFrom(input.url)).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 32) || 'drop'}-${randomBytes(3).toString('hex')}`,
    name: input.name?.trim() || base?.name || retailerFrom(input.url),
    url: input.url,
    retailer: input.retailer ?? base?.retailer ?? retailerFrom(input.url),
    kind: input.kind,
    platform,
    queueSystem,
    opensAt: opensAtMs === null ? null : new Date(opensAtMs).toISOString(),
    timeZone: resolveTimeZone(input.timeZone) ?? base?.timeZone ?? null,
    leadMinutes,
    items,
    checkout,
    notify: [...(input.notify ?? base?.notify ?? ['push', 'inbox'])],
    readiness: keepReadiness ? base.readiness : readinessTemplate(input.kind, platform, queueSystem),
    reminders: input.reminders,
    wallet: input.wallet,
    maintain: input.maintain,
    alerts: input.alerts,
    // A dismissal is terminal in Station. Only an explicit opt-in starts a
    // new generation of alerts. Refresh and repair reuse the current one.
    alertRevision: (base?.alertRevision ?? 0) + (input.alerts && !base?.alerts ? 1 : 0),
    triggers: [
      ...(input.maintain ? maintenanceChecks(opensAtMs, now) : []),
      ...planTriggers(opensAtMs, input.kind, leadMinutes, now)
        .filter(t => !input.reminders || input.reminders.some(p => p === t.purpose)),
    ],
    status: base?.status ?? (input.kind === 'restock' || opensAtMs === null ? 'watching' : 'scheduled'),
    lastCheck: base?.lastCheck ?? null,
    timeline: base?.timeline ?? [{ at: iso, kind: 'created', note: 'Drop added.' }],
    createdAt: base?.createdAt ?? iso,
    updatedAt: iso,
  };
}

// Older watches used a waiting-room label even without a detected queue.
// Keep custom checklist items, notes, and answers intact on upgrade.
function refreshChecklist(drop: Drop): Drop {
  if (drop.queueSystem || drop.kind === 'restock') return drop;
  const readiness = drop.readiness.map((item) =>
    item.id === 'session' && item.label === 'Waiting room joined early'
      ? { ...item, label: 'Product page open' }
      : item,
  );
  return { ...drop, readiness };
}

interface StoreFile {
  version: 1;
  drops: Drop[];
}

/**
 * Drops kept as one JSON file in a directory the caller owns (for a Station
 * plugin, `PLUGIN_DATA`). Writes are serialized and atomic (temp file + rename).
 */
export class DropStore {
  private readonly file: string;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly dir: string,
    private readonly now: () => number = Date.now,
  ) {
    this.file = join(dir, 'drops.json');
  }

  private async read(): Promise<StoreFile> {
    try {
      const parsed = JSON.parse(await readFile(this.file, 'utf8')) as StoreFile;
      if (parsed?.version === 1 && Array.isArray(parsed.drops)) return { ...parsed, drops: parsed.drops.map(refreshChecklist) };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    return { version: 1, drops: [] };
  }

  private async write(data: StoreFile): Promise<void> {
    await mkdir(this.dir, { recursive: true });
    const tmp = `${this.file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
    await writeFile(tmp, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
    await rename(tmp, this.file);
  }

  private mutate<T>(fn: (data: StoreFile) => T): Promise<T> {
    const run = this.queue.then(async () => {
      const data = await this.read();
      const result = fn(data);
      await this.write(data);
      return result;
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  async list(): Promise<Drop[]> {
    await this.queue;
    const data = await this.read();
    return data.drops.sort((a, b) => (a.opensAt ?? '9999').localeCompare(b.opensAt ?? '9999'));
  }

  async get(id: string): Promise<Drop | null> {
    await this.queue;
    return (await this.read()).drops.find((d) => d.id === id) ?? null;
  }

  add(input: DropInput): Promise<Drop> {
    return this.mutate((data) => {
      const drop = materializeDrop(input, this.now());
      data.drops.push(drop);
      return drop;
    });
  }

  update(id: string, patch: DropPatch): Promise<Drop> {
    return this.mutate((data) => {
      const index = data.drops.findIndex((d) => d.id === id);
      const base = data.drops[index];
      if (!base) throw new DropInputError(`No drop with id "${id}".`);
      const merged: DropInput = {
        url: patch.url ?? base.url,
        name: patch.name ?? base.name,
        retailer: patch.retailer ?? base.retailer,
        kind: patch.kind ?? base.kind,
        platform: patch.platform ?? base.platform,
        queueSystem: patch.queueSystem === undefined ? base.queueSystem : patch.queueSystem,
        opensAt: patch.opensAt === undefined ? base.opensAt : patch.opensAt,
        timeZone: patch.timeZone ?? base.timeZone,
        leadMinutes: patch.leadMinutes ?? base.leadMinutes,
        items: patch.items ?? base.items,
        notify: patch.notify ?? base.notify,
        reminders: patch.reminders ?? base.reminders,
        wallet: patch.wallet ?? base.wallet,
        maintain: patch.maintain ?? base.maintain,
        alerts: patch.alerts ?? base.alerts,
        ...(patch.straightToCheckout === undefined ? {} : { straightToCheckout: patch.straightToCheckout }),
        ...(patch.discountCode === undefined ? {} : { discountCode: patch.discountCode }),
      };
      const keepCheckout = !patch.items && !patch.url && !patch.platform && patch.straightToCheckout === undefined && patch.discountCode === undefined;
      let next = materializeDrop(merged, this.now(), base);
      if (keepCheckout) next = { ...next, checkout: base.checkout };
      if (base.opensAt !== next.opensAt || !keepCheckout) {
        // A store sign-in or card answer can survive a moved opening. A
        // previous waiting room and stock observation cannot prove this one.
        next = { ...next, lastCheck: null, readiness: next.readiness.map(item =>
          item.id === 'session' ? { ...item, state: 'later' as const } : item) };
      }
      if (patch.status) next = { ...next, status: patch.status };
      data.drops[index] = next;
      return next;
    });
  }

  remove(id: string): Promise<boolean> {
    return this.mutate((data) => {
      const before = data.drops.length;
      data.drops = data.drops.filter((d) => d.id !== id);
      return data.drops.length !== before;
    });
  }

  setReadiness(id: string, itemId: string, state: ReadinessState, detail?: string): Promise<Drop> {
    return this.patchDrop(id, (d) => {
      const known = d.readiness.some((r) => r.id === itemId);
      const readiness = known
        ? d.readiness.map((r) => (r.id === itemId ? { ...r, state, ...(detail === undefined ? {} : { detail }) } : r))
        : [...d.readiness, { id: itemId, label: itemId.replace(/[-_]/g, ' '), state, ...(detail === undefined ? {} : { detail }) }];
      return { ...d, readiness };
    });
  }

  record(id: string, kind: string, note: string, status?: DropStatus): Promise<Drop> {
    return this.patchDrop(id, (d) => {
      const event: TimelineEvent = { at: new Date(this.now()).toISOString(), kind: kind.slice(0, 40), note: note.slice(0, 500) };
      return { ...d, timeline: [...d.timeline, event].slice(-MAX_TIMELINE), ...(status ? { status } : {}) };
    });
  }

  async startRehearsal(id: string) {
    return this.patchDrop(id, d => {
      const started = this.now();
      if (d.rehearsal && !d.rehearsal.result && started - d.rehearsal.started < 300_000) return d;
      return { ...d, rehearsal: { token: `probe_${randomBytes(16).toString('hex')}`, started } };
    });
  }

  async finishRehearsal(id: string, token: string, result?: NonNullable<Drop['rehearsal']>['result']) {
    return this.patchDrop(id, d => {
      const r = d.rehearsal;
      if (!r || r.token !== token || (!result && !r.result)) throw new DropInputError('Rehearsal changed. Refresh this watch.');
      if (result && r.result) return d;
      return { ...d, rehearsal: result ? { ...r, result } : { ...r, acknowledgedAt: new Date(this.now()).toISOString() } };
    });
  }

  setCheck(id: string, summary: DropCheckSummary): Promise<Drop> {
    return this.patchDrop(id, (d) => ({ ...d, lastCheck: summary }));
  }

  private patchDrop(id: string, fn: (d: Drop) => Drop): Promise<Drop> {
    return this.mutate((data) => {
      const index = data.drops.findIndex((d) => d.id === id);
      const base = data.drops[index];
      if (!base) throw new DropInputError(`No drop with id "${id}".`);
      const next = { ...fn(base), updatedAt: new Date(this.now()).toISOString() };
      data.drops[index] = next;
      return next;
    });
  }
}
