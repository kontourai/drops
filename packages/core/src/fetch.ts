import { decodeTextBody, fetchSource } from '@kontourai/forage/fetch';

export interface FetchedPage {
  readonly url: string;
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}

export type FetchOutcome = { readonly ok: true; readonly page: FetchedPage } | { readonly ok: false; readonly error: string };

/** Fetches one public URL. Implementations must never throw. */
export type PageFetcher = (url: string) => Promise<FetchOutcome>;

export interface ForageFetcherOptions {
  /** Sent as the User-Agent. Name the tool and a contact you control. */
  readonly userAgent: string;
  /** Minimum gap between requests to one host. Default 2000 ms, never below 1000. */
  readonly minDelayMs?: number;
  readonly timeoutMs?: number;
  readonly respectRobots?: boolean;
  /** Test-only: exact loopback origins (e.g. `http://127.0.0.1:4321`) a local fixture server may use. */
  readonly testOnlyAllowedLoopbackOrigins?: readonly string[];
}

/**
 * A {@link PageFetcher} over Forage: guarded egress (no private or metadata
 * addresses, pinned DNS, revalidated redirects), robots rules and a per-host
 * politeness delay. Use it for any URL a person or agent supplies.
 */
export function forageFetcher(options: ForageFetcherOptions): PageFetcher {
  const politenessState = new Map<string, number>();
  const robotsCache = new Map();
  let n = 0;
  return async (url) => {
    try {
      const parsed = new URL(url);
      if (!/^https?:$/.test(parsed.protocol)) return { ok: false, error: 'Only http and https pages can be read.' };
    } catch {
      return { ok: false, error: 'That is not a valid URL.' };
    }
    const result = await fetchSource(
      {
        id: `drops-${++n}`,
        url,
        userAgent: options.userAgent,
        minDelayMs: Math.max(1000, options.minDelayMs ?? 2000),
        timeoutMs: options.timeoutMs ?? 15_000,
        retries: 1,
        respectRobots: options.respectRobots ?? true,
        revalidate: false,
        egress: options.testOnlyAllowedLoopbackOrigins?.length
          ? { guarded: true, testOnlyAllowedLoopbackOrigins: options.testOnlyAllowedLoopbackOrigins }
          : { guarded: true },
      },
      { politenessState, robotsCache },
    );
    if (result.error || !result.snapshot) {
      const error = result.error;
      return { ok: false, error: error ? `${error.kind}${error.status ? ` (${error.status})` : ''}: ${error.message}` : 'No response.' };
    }
    const snap = result.snapshot;
    const body = typeof snap.body === 'string' ? snap.body : decodeTextBody(snap.body, snap.declaredCharset ?? null).text;
    return { ok: true, page: { url: snap.url, status: snap.status, headers: snap.headers ?? {}, body } };
  };
}
