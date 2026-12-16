/** A storefront technology Drops can recognize from a public page. */
export type Platform =
  | 'shopify'
  | 'woocommerce'
  | 'bigcommerce'
  | 'salesforce-commerce'
  | 'magento'
  | 'squarespace'
  | 'unknown';

/** A virtual waiting room or queue system recognized on a page. */
export type QueueSystem =
  | 'queue-it'
  | 'cloudflare-waiting-room'
  | 'akamai-visitor-prioritization'
  | 'unknown';

/** How a release sells, which decides its plan and checklist. */
export type DropKind = 'timed-queue' | 'registered' | 'restock';

/** A short quote from a page that supports a finding. */
export interface Evidence {
  /** Where on the page it came from, e.g. `header:x-shopid`, `json-ld`, `text`. */
  readonly where: string;
  /** A verbatim excerpt, at most a few hundred characters. */
  readonly excerpt: string;
}

export interface Detection<T> {
  readonly value: T;
  readonly evidence: readonly Evidence[];
}

export interface Variant {
  /** The platform's id for this purchasable variant (Shopify variant id, Woo product id...). */
  readonly id: string;
  readonly title: string;
  readonly available: boolean | null;
  /** Price in the store's minor units when known. */
  readonly priceMinor: number | null;
  readonly sku: string | null;
}

export interface Product {
  readonly name: string | null;
  readonly url: string;
  readonly handle: string | null;
  readonly productId: string | null;
  readonly currency: string | null;
  readonly image: string | null;
  readonly variants: readonly Variant[];
  readonly available: boolean | null;
}

/** A candidate release time found on a page, with how it was found. */
export interface TimeCandidate {
  /** ISO 8601 instant (UTC). */
  readonly at: string;
  readonly epochMs: number;
  readonly basis: 'json-ld' | 'time-element' | 'countdown-attribute' | 'meta' | 'text';
  /** 0..1; structured data ranks above prose. */
  readonly confidence: number;
  readonly evidence: Evidence;
  /** The time zone used to read a local time, when the source gave one. */
  readonly timeZone: string | null;
}

export interface CartItem {
  readonly variantId: string;
  readonly quantity: number;
}

export interface CheckoutLink {
  readonly url: string;
  /** What opening it does: lands in a filled cart, or goes straight to checkout. */
  readonly lands: 'cart' | 'checkout' | 'product';
  readonly platform: Platform;
  readonly note: string;
}

export type ReadinessState = 'ready' | 'check' | 'later' | 'unknown';

export interface ReadinessItem {
  readonly id: string;
  readonly label: string;
  readonly state: ReadinessState;
  readonly detail?: string;
}

export interface Trigger {
  /** Stable id within a drop, e.g. `t-30m`. */
  readonly id: string;
  /** Minutes before the open time; negative values are after it. */
  readonly offsetMinutes: number;
  readonly atMs: number;
  readonly purpose: 'remind' | 'preflight' | 'open-session' | 'confirm-queue' | 'watch';
  readonly summary: string;
}

export type NotifyChannel = 'push' | 'sound' | 'inbox';

export type DropStatus =
  | 'watching'
  | 'scheduled'
  | 'live'
  | 'in-queue'
  | 'your-turn'
  | 'checkout'
  | 'done'
  | 'missed'
  | 'cancelled';

export interface TimelineEvent {
  readonly at: string;
  readonly kind: string;
  readonly note: string;
}

export type Reminder = 'remind' | 'preflight' | 'open-session' | 'confirm-queue';
export type Wallet = 'Store checkout' | 'Shop Pay' | 'Apple Pay' | 'Google Pay' | 'PayPal' | 'Other wallet';

export interface Rehearsal {
  readonly token: string;
  readonly started: number;
  readonly result?: {
    readonly at: string;
    readonly available: boolean | null;
    readonly opensAt: string | null;
    readonly issues: readonly string[];
    readonly scenarios?: readonly {name:string; passed:boolean}[];
  };
  readonly acknowledgedAt?: string;
}

export interface Drop {
  readonly reminders?: readonly Reminder[];
  readonly wallet?: Wallet;
  readonly maintain?: boolean;
  readonly alerts?: boolean;
  readonly alertRevision?: number;
  readonly rehearsal?: Rehearsal;
  readonly id: string;
  readonly name: string;
  readonly url: string;
  readonly retailer: string | null;
  readonly kind: DropKind;
  readonly platform: Platform;
  readonly queueSystem: QueueSystem | null;
  /** The open time as an instant, when known. */
  readonly opensAt: string | null;
  /** The IANA zone the open time was announced in, for display. */
  readonly timeZone: string | null;
  readonly leadMinutes: number;
  readonly items: readonly CartItem[];
  readonly checkout: CheckoutLink | null;
  readonly notify: readonly NotifyChannel[];
  readonly readiness: readonly ReadinessItem[];
  readonly triggers: readonly Trigger[];
  readonly status: DropStatus;
  readonly lastCheck: DropCheckSummary | null;
  readonly timeline: readonly TimelineEvent[];
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface DropCheckSummary {
  readonly at: string;
  readonly available: boolean | null;
  readonly availableVariants: number | null;
  readonly opensAt: string | null;
  readonly fingerprint: string;
  readonly error: string | null;
}
