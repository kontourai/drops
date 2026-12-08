/**
 * Small, dependency-free readers over untrusted HTML. They never execute
 * anything and tolerate malformed input; a miss returns empty, never throws.
 */

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  '#39': "'",
};

export function decodeEntities(text: string): string {
  return text.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (whole, name: string) => {
    const lower = name.toLowerCase();
    if (lower in ENTITIES) return ENTITIES[lower] ?? whole;
    if (lower.startsWith('#x')) {
      const code = Number.parseInt(lower.slice(2), 16);
      return Number.isFinite(code) && code < 0x110000 ? String.fromCodePoint(code) : whole;
    }
    if (lower.startsWith('#')) {
      const code = Number.parseInt(lower.slice(1), 10);
      return Number.isFinite(code) && code < 0x110000 ? String.fromCodePoint(code) : whole;
    }
    return whole;
  });
}

/** Visible-ish text: scripts, styles and tags removed, whitespace collapsed. */
export function visibleText(html: string): string {
  return decodeEntities(
    html
      .replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
      .replace(/<noscript\b[\s\S]*?<\/noscript>/gi, ' ')
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<(br|p|div|li|h[1-6]|tr|section)\b[^>]*>/gi, '\n')
      .replace(/<[^>]+>/g, ' '),
  )
    .replace(/[ \t\r\f\v]+/g, ' ')
    .replace(/\s*\n\s*/g, '\n')
    .trim();
}

export function pageTitle(html: string): string | null {
  const match = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  return match?.[1] ? decodeEntities(match[1]).replace(/\s+/g, ' ').trim() || null : null;
}

/** Parsed `application/ld+json` blocks, flattened through `@graph` and arrays. */
export function jsonLd(html: string): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  const re = /<script\b[^>]*type\s*=\s*["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script>/gi;
  for (const match of html.matchAll(re)) {
    const body = match[1]?.trim();
    if (!body) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(body);
    } catch {
      continue;
    }
    collect(parsed, out, 0);
  }
  return out;
}

function collect(node: unknown, out: Record<string, unknown>[], depth: number): void {
  if (depth > 6 || node === null || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const item of node) collect(item, out, depth + 1);
    return;
  }
  const record = node as Record<string, unknown>;
  out.push(record);
  if (Array.isArray(record['@graph'])) collect(record['@graph'], out, depth + 1);
}

export function hasType(node: Record<string, unknown>, type: string): boolean {
  const value = node['@type'];
  const wanted = type.toLowerCase();
  if (typeof value === 'string') return value.toLowerCase() === wanted;
  return Array.isArray(value) && value.some((v) => typeof v === 'string' && v.toLowerCase() === wanted);
}

/** `<meta property|name="key" content="...">` values, keys lower-cased. */
export function metaTags(html: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const match of html.matchAll(/<meta\b[^>]*>/gi)) {
    const tag = match[0];
    const key = attr(tag, 'property') ?? attr(tag, 'name') ?? attr(tag, 'itemprop');
    const content = attr(tag, 'content');
    if (key && content !== null && !out.has(key.toLowerCase())) out.set(key.toLowerCase(), content);
  }
  return out;
}

/** One attribute's decoded value from a single tag's source, or null. */
export function attr(tag: string, name: string): string | null {
  const re = new RegExp(`\\s${name.replace(/[-]/g, '\\-')}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i');
  const match = re.exec(tag);
  if (!match) return null;
  return decodeEntities(match[1] ?? match[2] ?? match[3] ?? '');
}

/** Opening tags whose source includes the given attribute. */
export function tagsWithAttribute(html: string, name: string): string[] {
  const re = new RegExp(`<[a-z][a-z0-9-]*\\b[^>]*\\s${name.replace(/[-]/g, '\\-')}\\s*=[^>]*>`, 'gi');
  return [...html.matchAll(re)].map((m) => m[0]);
}

export function excerpt(text: string, index: number, length: number, radius = 60): string {
  const start = Math.max(0, index - radius);
  const end = Math.min(text.length, index + length + radius);
  return `${start > 0 ? '…' : ''}${text.slice(start, end).replace(/\s+/g, ' ').trim()}${end < text.length ? '…' : ''}`;
}

export function clip(text: string, max = 240): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}
