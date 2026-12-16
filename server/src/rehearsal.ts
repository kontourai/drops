import { analyzePage, buildCheckoutLink, type Drop, DropInputError, inspectUrl, summarizeCheck } from '@kontourai/drops';
import type { PlannedJob } from './plan-jobs.js';
import type { ServerDeps } from './server.js';

export function rehearsalJob(drop: Drop, agent: string): PlannedJob {
  const { token, started } = drop.rehearsal!;
  return {
    name: `rehearsal-${token.slice(6)}`,
    displayName: `Test alert · ${drop.name.slice(0, 90)}`,
    agent,
    schedule: { kind: 'at', timeMs: started + 5000, deleteAfterRun: true },
    prompt: `Rehearsal only. Call drops_check once with id "${token}" and no other arguments. Use no other tools. Reply "Test alert" and report issues or the verified result. Never add to cart, check out, open a browser, start another session, reload a waiting room or solve a site check. Do not schedule anything.`,
    notifyStart: false,
  };
}

// Feed synthetic observations to the same classifier used for live reads.
// These examples are private to this call and cannot update the stock baseline.
export function simulateRelease() {
  const at = '2027-01-05T15:00:00.000Z';
  const later = '2027-01-12T15:00:00.000Z';
  const sample = (available: boolean, time: string) =>
    analyzePage(
      {
        url: 'https://shop.example/products/test',
        html: `<time datetime="${time}">Release</time>`,
        productJson: JSON.stringify({
          title: 'Test',
          variants: [
            { id: 42, available },
            { id: 43, available: true },
          ],
        }),
      },
      { now: Date.parse('2027-01-01T00:00:00Z') },
    );
  const selected = ['42'];
  const ready = summarizeCheck({ ok: true, report: sample(true, at) }, null, at, selected);
  const sold = summarizeCheck({ ok: true, report: sample(false, at) }, ready.summary, at, selected);
  const moved = summarizeCheck({ ok: true, report: sample(false, later) }, sold.summary, at, selected);
  const blocked = summarizeCheck({ ok: false, error: 'Blocked' }, null, at, selected);
  return [
    { name: 'In stock', passed: ready.changes.some((c) => c.kind === 'available') },
    { name: 'Sold out', passed: sold.changes.some((c) => c.kind === 'sold-out') },
    { name: 'Time moved', passed: moved.changes.some((c) => c.kind === 'open-time-changed') },
    { name: 'Read blocked', passed: blocked.summary.available === null && Boolean(blocked.summary.error) },
  ];
}

export async function checkProbe(token: string, { store, fetcher, now }: ServerDeps) {
  const drop = (await store.list()).find((d) => d.rehearsal?.token === token);
  if (!drop?.rehearsal || now() - drop.rehearsal.started > 300_000)
    throw new DropInputError('Rehearsal expired. Start a new one.');
  if (drop.rehearsal.result) return drop.rehearsal.result;
  const { url, timeZone, items, platform, checkout } = drop;
  const address = new URL(url);
  if (
    address.username ||
    address.password ||
    /\/(cart(?:\.php)?|checkout|orders?)(\/|$)/i.test(address.pathname) ||
    [...address.searchParams.keys()].some((key) => /^(add-to-cart|checkout|action)$/i.test(key))
  ) {
    throw new DropInputError('Use a product page for a rehearsal.');
  }
  const page = await inspectUrl(url, { fetcher, now, defaultTimeZone: timeZone });
  const { summary } = summarizeCheck(
    page,
    null,
    new Date(now()).toISOString(),
    items.map((i) => i.variantId),
  );
  const issues: string[] = [];
  if (!page.ok) issues.push(page.blocked ? 'The store requires your browser.' : 'The store could not be reached.');
  else {
    if (new URL(page.report.finalUrl).origin !== new URL(url).origin) issues.push('The store redirected to another site.');
    if (items.some((i) => !page.report.product.variants.some((v) => v.id === i.variantId)))
      issues.push('The selected option could not be verified.');
    if (summary.available === null) issues.push('Stock could not be determined.');
    if (drop.opensAt && !summary.opensAt) issues.push('The store did not confirm the opening time.');
    if (drop.opensAt && summary.opensAt && summary.opensAt !== drop.opensAt)
      issues.push('The store lists a different opening time. Review the schedule.');
  }
  const link = checkout && new URL(checkout.url);
  const built = buildCheckoutLink(platform, url, items, {
    straightToCheckout: checkout?.lands === 'checkout',
    discountCode: link?.searchParams.get('discount') ?? undefined,
  });
  if (!link || link.origin !== new URL(url).origin || link.href !== (built?.url ?? url))
    issues.push('Review the product or checkout link.');
  const scenarios = simulateRelease();
  if (scenarios.some((test) => !test.passed)) issues.push('A simulated release did not produce its expected result.');
  const result = { at: summary.at, available: summary.available, opensAt: summary.opensAt, issues, scenarios };
  return (await store.finishRehearsal(drop.id, token, result)).rehearsal!.result;
}
