import { attr, excerpt, hasType, jsonLd, metaTags, tagsWithAttribute, visibleText } from './html.js';
import type { TimeCandidate } from './types.js';

/** Common retail abbreviations mapped to the IANA zone they are usually announced in. */
export const ZONE_ABBREVIATIONS: Readonly<Record<string, string>> = {
  EASTERN: 'America/New_York',
  ET: 'America/New_York',
  EST: 'America/New_York',
  EDT: 'America/New_York',
  CENTRAL: 'America/Chicago',
  CT: 'America/Chicago',
  CST: 'America/Chicago',
  CDT: 'America/Chicago',
  MOUNTAIN: 'America/Denver',
  MT: 'America/Denver',
  MST: 'America/Denver',
  MDT: 'America/Denver',
  PACIFIC: 'America/Los_Angeles',
  PT: 'America/Los_Angeles',
  PST: 'America/Los_Angeles',
  PDT: 'America/Los_Angeles',
  UTC: 'UTC',
  GMT: 'UTC',
  BST: 'Europe/London',
  CET: 'Europe/Paris',
  CEST: 'Europe/Paris',
  JST: 'Asia/Tokyo',
  AEST: 'Australia/Sydney',
  AEDT: 'Australia/Sydney',
};

export function isTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/** Resolve an IANA name or a known abbreviation; null when neither. */
export function resolveTimeZone(zone: string | null | undefined): string | null {
  if (!zone) return null;
  const upper = zone.trim().toUpperCase();
  if (upper in ZONE_ABBREVIATIONS) return ZONE_ABBREVIATIONS[upper] ?? null;
  return isTimeZone(zone.trim()) ? zone.trim() : null;
}

/** Offset of `timeZone` from UTC at instant `ms`, in milliseconds. */
export function zoneOffsetMs(ms: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(ms));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
  return asUtc - Math.floor(ms / 1000) * 1000;
}

export interface LocalDateTime {
  readonly year: number;
  readonly month: number; // 1-12
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
}

/**
 * The instant at which the wall clock in `timeZone` reads `local`. In a DST gap
 * the later valid instant is used; in an overlap, the earlier one.
 */
export function zonedTimeToEpochMs(local: LocalDateTime, timeZone: string): number {
  const naive = Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute);
  const first = naive - zoneOffsetMs(naive, timeZone);
  const second = naive - zoneOffsetMs(first, timeZone);
  if (first === second) return first;
  // Overlap or gap: prefer whichever round-trips; else the later (gap).
  const roundTrips = (ms: number) => ms + zoneOffsetMs(ms, timeZone) === naive;
  if (roundTrips(Math.min(first, second))) return Math.min(first, second);
  if (roundTrips(Math.max(first, second))) return Math.max(first, second);
  return Math.max(first, second);
}

/** Parse `YYYY-MM-DDTHH:mm` (no offset) as wall time in `timeZone`; ISO strings with an offset are taken as-is. */
export function parseLocalOrInstant(value: string, timeZone: string | null): number | null {
  const trimmed = value.trim();
  if (/[zZ]$|[+-]\d{2}:?\d{2}$/.test(trimmed)) {
    const ms = Date.parse(trimmed);
    return Number.isFinite(ms) ? ms : null;
  }
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/.exec(trimmed);
  if (!match) return null;
  const zone = resolveTimeZone(timeZone) ?? 'UTC';
  return zonedTimeToEpochMs(
    {
      year: Number(match[1]),
      month: Number(match[2]),
      day: Number(match[3]),
      hour: Number(match[4] ?? 0),
      minute: Number(match[5] ?? 0),
    },
    zone,
  );
}

/** Format an instant as wall time in a zone, e.g. `Sat, Dec 12, 10:00 AM EST`. */
export function formatInZone(ms: number, timeZone: string): string {
  return new Intl.DateTimeFormat('en-US', {
    timeZone,
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: 'short',
  }).format(new Date(ms));
}

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
};

const KEYWORDS = /\b(launch(?:es|ing)?|releas(?:e|es|ing)|drops?|dropping|available|on sale|goes live|go live|presale|pre-sale|restock(?:ing)?|opens?|tickets?)\b/i;

const ZONE_PATTERN = `(${Object.keys(ZONE_ABBREVIATIONS).join('|')})`;
const MONTH_PATTERN = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const TIME_PATTERN = '(\\d{1,2})(?::(\\d{2}))?\\s*(a\\.?m\\.?|p\\.?m\\.?)?';

const TEXT_PATTERNS: readonly { re: RegExp; read: (m: RegExpExecArray) => Omit<LocalDateTime, 'year'> & { year: number | null; zone: string | null } | null }[] = [
  {
    // December 12(th)(, 2026) (at|@|,|–) 10(:00) am (ET)
    re: new RegExp(`${MONTH_PATTERN}\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(\\d{4}))?\\s*(?:at|@|,|-|–|—)?\\s*${TIME_PATTERN}\\s*${ZONE_PATTERN}?\\b`, 'gi'),
    read: (m) => withTime(MONTHS[m[1]!.slice(0, m[1]!.toLowerCase().startsWith('sept') ? 4 : 3).toLowerCase()] ?? 0, Number(m[2]), m[3], m[4], m[5], m[6], m[7]),
  },
  {
    // 12/12(/2026) (at) 10am ET  — US month/day order
    re: new RegExp(`\\b(\\d{1,2})\\/(\\d{1,2})(?:\\/(\\d{2,4}))?\\s*(?:at|@|,|-|–)?\\s*${TIME_PATTERN}\\s*${ZONE_PATTERN}?\\b`, 'gi'),
    read: (m) => withTime(Number(m[1]), Number(m[2]), m[3], m[4], m[5], m[6], m[7]),
  },
];

function withTime(
  month: number,
  day: number,
  yearText: string | undefined,
  hourText: string | undefined,
  minuteText: string | undefined,
  meridiem: string | undefined,
  zone: string | undefined,
) {
  if (!month || month > 12 || !day || day > 31 || hourText === undefined) return null;
  let hour = Number(hourText);
  const minute = Number(minuteText ?? 0);
  if (!meridiem && minuteText === undefined) return null; // "12/12 10" is too ambiguous
  if (meridiem) {
    if (hour < 1 || hour > 12) return null;
    const pm = meridiem.toLowerCase().startsWith('p');
    hour = (hour % 12) + (pm ? 12 : 0);
  }
  if (hour > 23 || minute > 59) return null;
  let year: number | null = yearText ? Number(yearText) : null;
  if (year !== null && year < 100) year += 2000;
  return { month, day, hour, minute, year, zone: zone ?? null };
}

export interface FindTimesOptions {
  /** Reference time, for year inference and to drop stale candidates. */
  readonly now: number;
  /** Zone to read times that name none, e.g. the store's home zone. */
  readonly defaultTimeZone?: string | null;
  readonly limit?: number;
}

/**
 * Candidate release times on a page: structured data first, then countdown
 * attributes and `<time>` elements, then dated phrases near words like
 * "launch" or "on sale". Each candidate carries the excerpt it came from.
 */
export function findDropTimes(html: string, options: FindTimesOptions): TimeCandidate[] {
  const { now } = options;
  const fallbackZone = resolveTimeZone(options.defaultTimeZone) ?? null;
  const out: TimeCandidate[] = [];
  const push = (ms: number | null, basis: TimeCandidate['basis'], confidence: number, where: string, quote: string, zone: string | null) => {
    if (ms === null || !Number.isFinite(ms)) return;
    if (ms < now - 6 * 3600_000 || ms > now + 400 * 86400_000) return;
    out.push({ at: new Date(ms).toISOString(), epochMs: ms, basis, confidence, evidence: { where, excerpt: quote }, timeZone: zone });
  };

  for (const node of jsonLd(html)) {
    const offers = node['offers'];
    const offerList = Array.isArray(offers) ? offers : offers && typeof offers === 'object' ? [offers] : [];
    for (const offer of offerList as Record<string, unknown>[]) {
      for (const key of ['availabilityStarts', 'validFrom'] as const) {
        const value = offer?.[key];
        if (typeof value === 'string') {
          push(parseLocalOrInstant(value, fallbackZone), 'json-ld', key === 'availabilityStarts' ? 0.95 : 0.6, `json-ld:offers.${key}`, `${key}: ${value}`, fallbackZone);
        }
      }
    }
    if (hasType(node, 'Event') && typeof node['startDate'] === 'string') {
      push(parseLocalOrInstant(node['startDate'], fallbackZone), 'json-ld', 0.7, 'json-ld:Event.startDate', `startDate: ${node['startDate']}`, fallbackZone);
    }
  }

  for (const [key, value] of metaTags(html)) {
    if (/availability_starts|release_date|launch_date/.test(key)) {
      push(parseLocalOrInstant(value, fallbackZone), 'meta', 0.8, `meta:${key}`, `${key}: ${value}`, fallbackZone);
    }
  }

  for (const tag of html.match(/<[a-z][a-z0-9-]*\b[^>]*\sdata-(?:countdown|launch|release|drop|start|available)[a-z-]*\s*=[^>]*>/gi) ?? []) {
    for (const match of tag.matchAll(/\s(data-(?:countdown|launch|release|drop|start|available)[a-z-]*)\s*=\s*["']([^"']+)["']/gi)) {
      const value = match[2]!.trim();
      let ms: number | null = null;
      if (/^\d{13}$/.test(value)) ms = Number(value);
      else if (/^\d{10}$/.test(value)) ms = Number(value) * 1000;
      else ms = parseLocalOrInstant(value, fallbackZone);
      push(ms, 'countdown-attribute', 0.85, `attribute:${match[1]}`, `${match[1]}="${value}"`, fallbackZone);
    }
  }

  for (const tag of tagsWithAttribute(html, 'datetime')) {
    if (!/^<time\b/i.test(tag)) continue;
    const value = attr(tag, 'datetime');
    if (!value || !/\d{2}:\d{2}/.test(value)) continue;
    const idx = html.indexOf(tag);
    const context = visibleText(html.slice(Math.max(0, idx - 300), idx + tag.length + 120));
    push(parseLocalOrInstant(value, fallbackZone), 'time-element', KEYWORDS.test(context) ? 0.75 : 0.45, 'time[datetime]', `${value} — ${context.slice(-160)}`, fallbackZone);
  }

  const text = visibleText(html);
  for (const pattern of TEXT_PATTERNS) {
    pattern.re.lastIndex = 0;
    for (let m = pattern.re.exec(text); m; m = pattern.re.exec(text)) {
      const read = pattern.read(m);
      if (!read) continue;
      const zone = resolveTimeZone(read.zone) ?? fallbackZone;
      const nearby = text.slice(Math.max(0, m.index - 100), m.index + m[0].length + 40);
      const keyword = KEYWORDS.test(nearby);
      const years = read.year !== null ? [read.year] : [new Date(now).getUTCFullYear(), new Date(now).getUTCFullYear() + 1];
      for (const year of years) {
        const ms = zonedTimeToEpochMs({ ...read, year }, zone ?? 'UTC');
        if (read.year === null && ms < now - 6 * 3600_000) continue;
        const confidence = (keyword ? 0.6 : 0.3) + (read.zone ? 0.1 : 0) + (read.year !== null ? 0.05 : 0);
        push(ms, 'text', Math.min(confidence, 0.8), 'text', excerpt(text, m.index, m[0].length), zone);
        break;
      }
    }
  }

  const unique = new Map<number, TimeCandidate>();
  for (const c of out) {
    const prev = unique.get(c.epochMs);
    if (!prev || prev.confidence < c.confidence) unique.set(c.epochMs, c);
  }
  return [...unique.values()]
    .sort((a, b) => b.confidence - a.confidence || a.epochMs - b.epochMs)
    .slice(0, options.limit ?? 8);
}
