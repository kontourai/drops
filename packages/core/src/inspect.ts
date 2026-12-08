import { createHash } from 'node:crypto';
import { buildCheckoutLink, productPageLink } from './checkout.js';
import { detectPlatform, detectQueueSystem } from './detect.js';
import type { PageFetcher } from './fetch.js';
import { pageTitle, visibleText } from './html.js';
import { extractProduct, mergeProducts, parseShopifyProductJson, shopifyProductJsonUrl } from './product.js';
import { classifyPage, type PageState } from './queue-state.js';
import { findDropTimes } from './time.js';
import type { CheckoutLink, Detection, DropCheckSummary, DropKind, Platform, Product, QueueSystem, TimeCandidate } from './types.js';

export interface InspectDeps {
  readonly fetcher: PageFetcher;
  readonly now?: () => number;
  /** Zone for times the page states without one. */
  readonly defaultTimeZone?: string | null;
}

export interface InspectReport {
  readonly url: string;
  readonly finalUrl: string;
  readonly status: number;
  readonly title: string | null;
  readonly platform: Detection<Platform>;
  readonly queueSystem: Detection<QueueSystem> | null;
  readonly product: Product;
  readonly pageState: PageState;
  readonly times: readonly TimeCandidate[];
  /** Best guess at how this release sells; the person or agent confirms it. */
  readonly kindGuess: DropKind;
  /** A cart link for the first variant, when the platform has one. */
  readonly checkoutPreview: CheckoutLink | null;
  readonly notes: readonly string[];
}

export type InspectResult = { readonly ok: true; readonly report: InspectReport } | { readonly ok: false; readonly error: string };

/**
 * Read a product or release page once and report everything Drops can tell:
 * platform, waiting-room system, product and variants with ids, candidate
 * open times with the quotes they came from, and a cart-link preview.
 * Read-only; at most two polite requests (the page, and Shopify's product JSON).
 */
export async function inspectUrl(url: string, deps: InspectDeps): Promise<InspectResult> {
  const now = deps.now?.() ?? Date.now();
  const fetched = await deps.fetcher(url);
  if (!fetched.ok) return { ok: false, error: fetched.error };
  const page = fetched.page;
  const html = page.body;
  const input = { url: page.url, html, headers: page.headers };
  const platform = detectPlatform(input);
  const queueSystem = detectQueueSystem(input);
  const notes: string[] = [];

  let product = extractProduct(html, page.url, platform.value);
  if (platform.value === 'shopify') {
    const feedUrl = shopifyProductJsonUrl(page.url);
    if (feedUrl) {
      const feed = await deps.fetcher(feedUrl);
      if (feed.ok && feed.page.status < 400) {
        product = mergeProducts(product, parseShopifyProductJson(feed.page.body, page.url));
      } else {
        notes.push('Shopify product JSON was not readable; variant ids come from the page only.');
      }
    }
  }

  const text = visibleText(html);
  const title = pageTitle(html);
  const state = classifyPage({ url: page.url, title, text }).state;
  const times = findDropTimes(html, { now, defaultTimeZone: deps.defaultTimeZone ?? null });

  const kindGuess: DropKind = /\b(register|registration|verified fan|presale code|enter the draw|raffle|lottery)\b/i.test(text)
    ? 'registered'
    : times.length > 0 || queueSystem
      ? 'timed-queue'
      : 'restock';

  const first = product.variants.find((v) => v.available !== false) ?? product.variants[0];
  let checkoutPreview: CheckoutLink | null = null;
  if (first) {
    try {
      checkoutPreview = buildCheckoutLink(platform.value, page.url, [{ variantId: first.id, quantity: 1 }]);
    } catch {
      checkoutPreview = null;
    }
  }
  if (!checkoutPreview && platform.value !== 'unknown') checkoutPreview = productPageLink(platform.value, page.url);
  if (times.length === 0) notes.push('No open time found on the page. Check the store\'s announcements or social posts.');
  if (product.variants.length === 0) notes.push('No variant ids found; the page may load them with JavaScript.');

  return {
    ok: true,
    report: {
      url,
      finalUrl: page.url,
      status: page.status,
      title,
      platform,
      queueSystem,
      product,
      pageState: state,
      times,
      kindGuess,
      checkoutPreview,
      notes,
    },
  };
}

export interface CheckChange {
  readonly kind: 'available' | 'sold-out' | 'open-time-changed' | 'open-time-found' | 'page-changed' | 'error';
  readonly note: string;
}

/** Compare a fresh inspection with the last check; the changes are what to tell someone about. */
export function summarizeCheck(
  result: InspectResult,
  previous: DropCheckSummary | null,
  nowIso: string,
): { readonly summary: DropCheckSummary; readonly changes: CheckChange[] } {
  if (!result.ok) {
    const summary: DropCheckSummary = {
      at: nowIso,
      available: previous?.available ?? null,
      availableVariants: previous?.availableVariants ?? null,
      opensAt: previous?.opensAt ?? null,
      fingerprint: previous?.fingerprint ?? '',
      error: result.error,
    };
    return { summary, changes: [{ kind: 'error', note: result.error }] };
  }
  const r = result.report;
  const availableVariants = r.product.variants.filter((v) => v.available === true).length;
  const available = r.product.available ?? (r.pageState === 'available' ? true : r.pageState === 'sold-out' ? false : null);
  const opensAt = r.times[0]?.at ?? null;
  const fingerprint = createHash('sha256')
    .update(JSON.stringify([available, r.product.variants.map((v) => [v.id, v.available]), opensAt, r.pageState]))
    .digest('hex')
    .slice(0, 16);
  const summary: DropCheckSummary = { at: nowIso, available, availableVariants, opensAt, fingerprint, error: null };
  const changes: CheckChange[] = [];
  if (previous && !previous.error) {
    if (available === true && previous.available !== true) changes.push({ kind: 'available', note: `In stock now (${availableVariants} variant${availableVariants === 1 ? '' : 's'}).` });
    if (available === false && previous.available === true) changes.push({ kind: 'sold-out', note: 'Sold out.' });
    if (opensAt && previous.opensAt && opensAt !== previous.opensAt) changes.push({ kind: 'open-time-changed', note: `Open time now reads ${opensAt}.` });
    if (opensAt && !previous.opensAt) changes.push({ kind: 'open-time-found', note: `Open time found: ${opensAt}.` });
    if (changes.length === 0 && fingerprint !== previous.fingerprint) changes.push({ kind: 'page-changed', note: 'The product details changed.' });
  }
  return { summary, changes };
}
