import { createHash } from 'node:crypto';
import { buildCheckoutLink, productPageLink } from './checkout.js';
import { detectPlatform, detectQueueSystem } from './detect.js';
import type { FetchOutcome, PageFetcher } from './fetch.js';
import { pageTitle, visibleText } from './html.js';
import { extractProduct, mergeProducts, parseShopifyProductJson, shopifyHandle, shopifyProductJsonUrl } from './product.js';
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
  /** The variant to buy first: the one the URL names, else the first in stock. */
  readonly selectedVariantId: string | null;
  readonly pageState: PageState;
  readonly times: readonly TimeCandidate[];
  /** Best guess at how this release sells; the person or agent confirms it. */
  readonly kindGuess: DropKind;
  /** A cart link for the first variant, when the platform has one. */
  readonly checkoutPreview: CheckoutLink | null;
  readonly notes: readonly string[];
}

/** A read the store refused to a server, with what to do instead. */
export interface BlockedRead {
  readonly blocked: true;
  readonly message: string;
  /** Steps for an agent to read the same page in the person's own browser. */
  readonly readInBrowser: readonly string[];
  /** What the URL alone says (name from the handle, a `?variant=` id). */
  readonly partial: InspectReport;
}

export type InspectResult =
  | { readonly ok: true; readonly report: InspectReport }
  | { readonly ok: false; readonly error: string; readonly blocked?: BlockedRead };

/**
 * A page as some reader saw it: fetched HTML, or what a browser showed
 * (visible text or an accessibility outline). Nothing here is fetched.
 */
export interface ObservedPage {
  /** Where the reader was; a Shopify `?variant=<id>` here names the chosen variant. */
  readonly url: string;
  readonly title?: string | null;
  /** Full HTML, when the reader has it. */
  readonly html?: string;
  /** Visible text or an accessibility outline, when that is all the reader has. */
  readonly text?: string;
  /** Shopify's `/products/<handle>.js` body, when the reader could get it. */
  readonly productJson?: string;
  /** The platform, when the reader already knows it. */
  readonly platform?: Platform;
  readonly headers?: Readonly<Record<string, string>>;
  readonly status?: number;
}

const CHALLENGE = /Checking your browser|Verify you are human|Pardon Our Interruption|Access Denied|cf-chl-|challenge-platform|px-captcha|_Incapsula_Resource/i;

/** Why a server read counts as refused by the store (rate limit, bot screen), or null. */
export function blockedReason(outcome: FetchOutcome): string | null {
  if (!outcome.ok) {
    const status = /\((403|429|503)\)/.exec(outcome.error)?.[1];
    return status ? `The store refused a read from a server (HTTP ${status}).` : null;
  }
  const { status, body } = outcome.page;
  if (status === 403 || status === 429 || status === 503) return `The store refused a read from a server (HTTP ${status}).`;
  if (status >= 400 && CHALLENGE.test(body.slice(0, 20_000))) return 'The store answered with a bot check instead of the page.';
  if (body.length < 30_000 && /Checking your browser|Verify you are human|Pardon Our Interruption/i.test(body)) return 'The store answered with a bot check instead of the page.';
  return null;
}

/** The variant a store URL names, e.g. Shopify's `?variant=4402`. */
export function variantFromUrl(url: string): string | null {
  try {
    const id = new URL(url).searchParams.get('variant');
    return id && /^\d{1,20}$/.test(id) ? id : null;
  } catch {
    return null;
  }
}

function nameFromUrl(url: string): string | null {
  const handle = shopifyHandle(url);
  if (!handle) return null;
  return handle.replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()).slice(0, 120);
}

/**
 * Steps for an agent with Station's browser tools to read a page in the
 * person's own browser session, then hand it back to `analyzePage`
 * (Drops: `drops_inspect` with `page`). Every step only reads.
 */
export function browserReadSteps(url: string): string[] {
  return [
    `browser_open ${url}, then browser_snapshot. The person approves browser use; one "Allow the Station browser for this session" covers it.`,
    'Ask the person to select their size and share the updated address. Shopify uses ?variant=<id>.',
    'Call the same Drops tool again with url set to the current address and page: { title, text } from the snapshot.',
  ];
}

/** Read everything Drops can tell from a page someone already has. Pure; nothing is fetched. */
export function analyzePage(observed: ObservedPage, options: { readonly now?: number; readonly defaultTimeZone?: string | null; readonly requestedUrl?: string } = {}): InspectReport {
  const now = options.now ?? Date.now();
  const url = observed.url;
  // Text is escaped so the HTML readers below see it as text, never as tags.
  const html = observed.html ?? (observed.text ? `<body>${observed.text.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</body>` : '');
  const feed = observed.productJson ? parseShopifyProductJson(observed.productJson, url) : null;
  const chosen = variantFromUrl(url);
  const notes: string[] = [];

  let platform = detectPlatform({ url, html, headers: observed.headers ?? {} });
  if (platform.value === 'unknown') {
    if (observed.platform && observed.platform !== 'unknown') platform = { value: observed.platform, evidence: [{ where: 'reader', excerpt: `given as ${observed.platform}` }] };
    else if (feed) platform = { value: 'shopify', evidence: [{ where: 'product-json', excerpt: 'Shopify product JSON' }] };
    else if (chosen && shopifyHandle(url)) platform = { value: 'shopify', evidence: [{ where: 'url', excerpt: url.slice(0, 160) }] };
  }
  const queueSystem = detectQueueSystem({ url, html, headers: observed.headers ?? {} });

  let product = extractProduct(html, url, platform.value);
  if (feed) product = mergeProducts(product, feed);
  if (chosen && !product.variants.some((v) => v.id === chosen)) {
    product = { ...product, variants: [{ id: chosen, title: 'Chosen on the store page', available: null, priceMinor: null, sku: null }, ...product.variants] };
  }
  if (!product.name) {
    const guess = observed.title?.split(/\s+[|–—-]\s+/)[0]?.trim() || nameFromUrl(url);
    if (guess) product = { ...product, name: guess };
  }

  const text = observed.text ?? visibleText(html);
  const title = observed.title ?? pageTitle(html);
  const state = classifyPage({ url, title, text }).state;
  const times = findDropTimes(html, { now, defaultTimeZone: options.defaultTimeZone ?? null });

  const kindGuess: DropKind = /\b(register|registration|verified fan|presale code|enter the draw|raffle|lottery)\b/i.test(text)
    ? 'registered'
    : times.length > 0 || queueSystem
      ? 'timed-queue'
      : 'restock';

  const preferred = (chosen ? product.variants.find((v) => v.id === chosen) : undefined) ?? product.variants.find((v) => v.available !== false) ?? product.variants[0];
  let checkoutPreview: CheckoutLink | null = null;
  if (preferred) {
    try {
      checkoutPreview = buildCheckoutLink(platform.value, url, [{ variantId: preferred.id, quantity: 1 }]);
    } catch {
      checkoutPreview = null;
    }
  }
  if (!checkoutPreview && platform.value !== 'unknown') checkoutPreview = productPageLink(platform.value, url);
  if (times.length === 0) notes.push('No open time found on the page. Check the store\'s announcements or social posts.');
  if (product.variants.length === 0) {
    notes.push(platform.value === 'shopify' ? 'No variant id yet: pick the size on the store page and use that link (it ends in ?variant=…).' : 'No variant ids found; the page may load them with JavaScript.');
  }

  return {
    url: options.requestedUrl ?? url,
    finalUrl: url,
    status: observed.status ?? 200,
    title,
    platform,
    queueSystem,
    product,
    selectedVariantId: preferred?.id ?? null,
    pageState: state,
    times,
    kindGuess,
    checkoutPreview,
    notes,
  };
}

/**
 * Read a product or release page once and report everything Drops can tell:
 * platform, waiting-room system, product and variants with ids, candidate
 * open times with the quotes they came from, and a cart-link preview.
 * Read-only; at most two polite requests (the page, and Shopify's product JSON).
 * A store that refuses servers yields `blocked`, with browser steps instead.
 */
export async function inspectUrl(url: string, deps: InspectDeps): Promise<InspectResult> {
  const now = deps.now?.() ?? Date.now();
  const fetched = await deps.fetcher(url);
  const refused = blockedReason(fetched);
  if (refused) {
    return {
      ok: false,
      error: refused,
      blocked: { blocked: true, message: refused, readInBrowser: browserReadSteps(url), partial: analyzePage({ url }, { now, defaultTimeZone: deps.defaultTimeZone ?? null }) },
    };
  }
  if (!fetched.ok) return { ok: false, error: fetched.error };
  const page = fetched.page;
  const input = { url: page.url, html: page.body, headers: page.headers };

  let productJson: string | undefined;
  const notes: string[] = [];
  if (detectPlatform(input).value === 'shopify') {
    const feedUrl = shopifyProductJsonUrl(page.url);
    if (feedUrl) {
      const feed = await deps.fetcher(feedUrl);
      if (feed.ok && feed.page.status < 400) productJson = feed.page.body;
      else notes.push('Shopify product JSON was not readable; variant ids come from the page only.');
    }
  }
  const report = analyzePage(
    { url: page.url, html: page.body, headers: page.headers, status: page.status, ...(productJson ? { productJson } : {}) },
    { now, defaultTimeZone: deps.defaultTimeZone ?? null, requestedUrl: url },
  );
  return { ok: true, report: { ...report, notes: [...notes, ...report.notes] } };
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
  watchedIds: readonly string[] = [],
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
  // A store can have other sizes in stock for the entire watch. Only an
  // observation of the requested variants can confirm that selection.
  const selected = watchedIds.map((id) => r.product.variants.find((v) => v.id === id));
  const variants = selected.length ? selected : r.product.variants;
  const availableVariants = variants.filter((v) => v?.available === true).length;
  const available = selected.length
    ? selected.some((v) => v?.available === false) ? false : availableVariants === selected.length ? true : null
    : r.product.available ?? (r.pageState === 'available' ? true : r.pageState === 'sold-out' ? false : null);
  const opensAt = r.times[0]?.at ?? null;
  const fingerprint = createHash('sha256')
    .update(JSON.stringify([available, variants.map((v) => [v?.id, v?.available]), opensAt, r.pageState]))
    .digest('hex')
    .slice(0, 16);
  const summary: DropCheckSummary = { at: nowIso, available, availableVariants, opensAt, fingerprint, error: null };
  const changes: CheckChange[] = [];
  if (available === true && previous?.available !== true) {
    changes.push({ kind: 'available', note: selected.length ? 'Your selection is in stock now.' : 'In stock now.' });
  }
  if (previous) {
    if (available === false && previous.available === true) changes.push({ kind: 'sold-out', note: 'Sold out.' });
    if (opensAt && previous.opensAt && opensAt !== previous.opensAt) changes.push({ kind: 'open-time-changed', note: `Open time now reads ${opensAt}.` });
    if (opensAt && !previous.opensAt) changes.push({ kind: 'open-time-found', note: `Open time found: ${opensAt}.` });
    if (changes.length === 0 && previous.fingerprint && fingerprint !== previous.fingerprint) changes.push({ kind: 'page-changed', note: 'The product details changed.' });
  }
  return { summary, changes };
}
