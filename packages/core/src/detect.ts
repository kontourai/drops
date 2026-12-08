import { clip, excerpt } from './html.js';
import type { Detection, Evidence, Platform, QueueSystem } from './types.js';

export interface PageInput {
  readonly url: string;
  readonly html: string;
  /** Response headers, any case. */
  readonly headers?: Readonly<Record<string, string>>;
}

interface Signal<T> {
  readonly value: T;
  readonly header?: RegExp;
  readonly headerName?: string;
  readonly body?: RegExp;
  readonly url?: RegExp;
}

const PLATFORM_SIGNALS: readonly Signal<Exclude<Platform, 'unknown'>>[] = [
  { value: 'shopify', headerName: 'x-shopid', header: /.+/ },
  { value: 'shopify', headerName: 'powered-by', header: /shopify/i },
  { value: 'shopify', body: /cdn\.shopify\.com|window\.Shopify\s*=|Shopify\.shop\s*=|shopify-section/i },
  { value: 'woocommerce', body: /wp-content\/plugins\/woocommerce|class=["'][^"']*\bwoocommerce\b|wc-block-/i },
  { value: 'bigcommerce', body: /cdn\d*\.bigcommerce\.com|BCData\s*=|stencil-utils/i },
  { value: 'salesforce-commerce', body: /demandware\.(static|store)|\/on\/demandware\.store\/|dwanalytics/i },
  { value: 'salesforce-commerce', headerName: 'x-dw-request-base-id', header: /.+/ },
  { value: 'magento', body: /Magento_[A-Za-z]+\/|mage\/cookies|data-mage-init/i },
  { value: 'magento', headerName: 'x-magento-tags', header: /.+/ },
  { value: 'squarespace', body: /static\d*\.squarespace\.com|Static\.SQUARESPACE_CONTEXT/i },
];

const QUEUE_SIGNALS: readonly Signal<Exclude<QueueSystem, 'unknown'>>[] = [
  { value: 'queue-it', url: /\.queue-it\.net\b/i },
  { value: 'queue-it', body: /static\.queue-it\.net|queueit_?(clientside|knownuser)|queueclient\.min\.js|QueueIT\./i },
  { value: 'queue-it', headerName: 'set-cookie', header: /QueueITAccepted/i },
  { value: 'cloudflare-waiting-room', body: /cf-waiting-room|You are now in line\.|waitTime.*cloudflare/i },
  { value: 'cloudflare-waiting-room', headerName: 'cf-waiting-room', header: /.+/ },
  { value: 'akamai-visitor-prioritization', body: /akavpau|akamai.{0,40}(waiting room|visitor prioritization)/i },
  { value: 'akamai-visitor-prioritization', headerName: 'set-cookie', header: /akavpau_/i },
];

function lowerHeaders(headers: PageInput['headers']): Map<string, string> {
  const out = new Map<string, string>();
  for (const [k, v] of Object.entries(headers ?? {})) out.set(k.toLowerCase(), v);
  return out;
}

function scan<T>(page: PageInput, signals: readonly Signal<T>[]): Map<T, Evidence[]> {
  const headers = lowerHeaders(page.headers);
  const found = new Map<T, Evidence[]>();
  const add = (value: T, ev: Evidence) => {
    const list = found.get(value) ?? [];
    if (!list.some((e) => e.where === ev.where)) list.push(ev);
    found.set(value, list);
  };
  for (const signal of signals) {
    if (signal.headerName && signal.header) {
      const value = headers.get(signal.headerName);
      if (value !== undefined && signal.header.test(value)) {
        add(signal.value, { where: `header:${signal.headerName}`, excerpt: clip(value, 120) });
      }
    }
    if (signal.url && signal.url.test(page.url)) {
      add(signal.value, { where: 'url', excerpt: clip(page.url, 160) });
    }
    if (signal.body) {
      const match = signal.body.exec(page.html);
      if (match) add(signal.value, { where: 'html', excerpt: excerpt(page.html, match.index, match[0].length, 40) });
    }
  }
  return found;
}

function strongest<T>(found: Map<T, Evidence[]>): [T, Evidence[]] | null {
  let best: [T, Evidence[]] | null = null;
  for (const entry of found) if (!best || entry[1].length > best[1].length) best = entry;
  return best;
}

/** Which storefront platform serves this page, with the evidence for it. */
export function detectPlatform(page: PageInput): Detection<Platform> {
  const best = strongest(scan(page, PLATFORM_SIGNALS));
  return best ? { value: best[0], evidence: best[1] } : { value: 'unknown', evidence: [] };
}

/** Which waiting-room system, if any, the page shows signs of. */
export function detectQueueSystem(page: PageInput): Detection<QueueSystem> | null {
  const best = strongest(scan(page, QUEUE_SIGNALS));
  return best ? { value: best[0], evidence: best[1] } : null;
}
