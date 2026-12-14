import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { analyzePage, inspectUrl, summarizeCheck } from '../../dist/index.js';

const fixture = (name) => readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8');
const NOW = Date.parse('2026-12-08T17:00:00Z');

function fakeFetcher(routes) {
  const calls = [];
  const fetcher = async (url) => {
    calls.push(url);
    const route = routes[url];
    if (!route) return { ok: false, error: 'http-error (404): not found' };
    return { ok: true, page: { url, status: 200, headers: route.headers ?? {}, body: route.body } };
  };
  return { fetcher, calls };
}

test('a Shopify release page yields platform, waiting room, variant ids, open time and a cart link', async () => {
  const { fetcher, calls } = fakeFetcher({
    'https://shop.example.com/products/runner-9-dune': { body: fixture('shopify-product.html'), headers: { 'X-ShopId': '123' } },
    'https://shop.example.com/products/runner-9-dune.js': { body: fixture('shopify-product.js.json') },
  });
  const result = await inspectUrl('https://shop.example.com/products/runner-9-dune', { fetcher, now: () => NOW });
  assert.equal(result.ok, true);
  const r = result.report;
  assert.equal(r.platform.value, 'shopify');
  assert.ok(r.platform.evidence.some((e) => e.where === 'header:x-shopid'));
  assert.equal(r.queueSystem?.value, 'queue-it');
  assert.deepEqual(r.product.variants.map((v) => [v.id, v.title, v.available]), [['4401', '9', false], ['4402', '9.5', false], ['4403', '10', false]]);
  assert.equal(r.product.name, 'Runner 9 "Dune"');
  assert.equal(r.product.image, 'https://cdn.shopify.com/s/files/1/runner9.jpg');
  assert.equal(r.times[0].at, '2026-12-12T15:00:00.000Z');
  assert.equal(r.times[0].basis, 'json-ld');
  assert.equal(r.kindGuess, 'timed-queue');
  assert.equal(r.pageState, 'not-yet');
  assert.equal(r.checkoutPreview?.url, 'https://shop.example.com/cart/4401:1?storefront=true');
  assert.deepEqual(calls, ['https://shop.example.com/products/runner-9-dune', 'https://shop.example.com/products/runner-9-dune.js']);
});

test('a WooCommerce product adds to cart by product id and reads as sold out', async () => {
  const { fetcher } = fakeFetcher({ 'https://kiln.example.com/product/mug/': { body: fixture('woo-product.html') } });
  const result = await inspectUrl('https://kiln.example.com/product/mug/', { fetcher, now: () => NOW });
  assert.equal(result.ok, true);
  const r = result.report;
  assert.equal(r.platform.value, 'woocommerce');
  assert.equal(r.product.productId, '512');
  assert.equal(r.product.available, false);
  assert.equal(r.pageState, 'sold-out');
  assert.equal(r.kindGuess, 'restock');
  assert.equal(r.checkoutPreview?.url, 'https://kiln.example.com/?add-to-cart=512&quantity=1');
});

test('a fetch failure is a result, not an exception', async () => {
  const { fetcher } = fakeFetcher({});
  const result = await inspectUrl('https://nowhere.example.com/', { fetcher, now: () => NOW });
  assert.deepEqual(result, { ok: false, error: 'http-error (404): not found' });
});

test('summarizeCheck reports a restock as the change worth telling someone', async () => {
  const soldOut = { ok: true, report: { product: { available: false, variants: [{ id: '1', available: false }] }, times: [], pageState: 'sold-out' } };
  const inStock = { ok: true, report: { product: { available: true, variants: [{ id: '1', available: true }] }, times: [], pageState: 'available' } };
  const first = summarizeCheck(soldOut, null, '2026-12-08T17:00:00.000Z');
  assert.deepEqual(first.changes, []);
  const same = summarizeCheck(soldOut, first.summary, '2026-12-08T17:10:00.000Z');
  assert.deepEqual(same.changes, []);
  const back = summarizeCheck(inStock, first.summary, '2026-12-08T17:20:00.000Z');
  assert.deepEqual(back.changes.map((c) => c.kind), ['available']);
  assert.equal(back.summary.availableVariants, 1);
  const failed = summarizeCheck({ ok: false, error: 'timeout: slow' }, back.summary, '2026-12-08T17:30:00.000Z');
  assert.equal(failed.summary.available, true, 'a failed look keeps the last known state');
  assert.deepEqual(failed.changes.map((c) => c.kind), ['error']);
});

test('a store that refuses servers is reported as blocked, with browser steps and what the URL says', async () => {
  const url = 'https://shop.example.com/products/runner-9-dune?variant=4402';
  for (const fetcher of [
    async () => ({ ok: false, error: 'http-error (429): HTTP 429 from https://shop.example.com/products/runner-9-dune' }),
    async (u) => ({ ok: true, page: { url: u, status: 200, headers: {}, body: '<html><title>Just a moment</title><body>Checking your browser before accessing</body></html>' } }),
  ]) {
    const result = await inspectUrl(url, { fetcher, now: () => NOW });
    assert.equal(result.ok, false);
    assert.ok(result.blocked, result.error);
    assert.match(result.blocked.readInBrowser[0], /^browser_open https:\/\/shop\.example\.com/);
    assert.ok(result.blocked.readInBrowser.some((s) => s.includes('?variant=')));
    const partial = result.blocked.partial;
    assert.equal(partial.product.name, 'Runner 9 Dune');
    assert.equal(partial.selectedVariantId, '4402');
    assert.equal(partial.platform.value, 'shopify');
    assert.equal(partial.checkoutPreview.url, 'https://shop.example.com/cart/4402:1?storefront=true');
  }
  // An ordinary 404 is an error, not a block.
  const missing = await inspectUrl(url, { fetcher: async () => ({ ok: false, error: 'http-error (404): gone' }), now: () => NOW });
  assert.equal(missing.blocked, undefined);
});

test('what a browser showed is enough: outline text for time, title and state; the URL for the variant', () => {
  const report = analyzePage(
    { url: 'https://shop.example.com/products/runner-9-dune?variant=4402', title: 'Runner 9 "Dune" – Example Supply', text: fixture('shopify-snapshot.txt') },
    { now: NOW, defaultTimeZone: 'America/New_York' },
  );
  assert.equal(report.platform.value, 'shopify');
  assert.equal(report.product.name, 'Runner 9 "Dune"');
  assert.equal(report.selectedVariantId, '4402');
  assert.equal(report.times[0]?.at, '2026-12-12T15:00:00.000Z');
  assert.equal(report.kindGuess, 'timed-queue');
  assert.equal(report.checkoutPreview.url, 'https://shop.example.com/cart/4402:1?storefront=true');

  // With the product JSON (read in the browser), every variant and its stock is known.
  const full = analyzePage(
    { url: 'https://shop.example.com/products/runner-9-dune', text: fixture('shopify-snapshot.txt'), productJson: fixture('shopify-product.js.json') },
    { now: NOW },
  );
  assert.deepEqual(full.product.variants.map((v) => v.id), ['4401', '4402', '4403']);
  // Page text with a tag-like string stays text.
  const odd = analyzePage({ url: 'https://x.example/p', text: 'Opens <script>alert(1)</script> December 12 at 10 AM ET' }, { now: NOW });
  assert.equal(odd.times[0]?.at, '2026-12-12T15:00:00.000Z');
});

test('a watch reports first observed stock, including after a failed read, only for a confirmed selection', () => {
  const report = analyzePage({
    url: 'https://shop.example.com/products/shoe',
    productJson: JSON.stringify({ variants: [{ id: 10, available: true }, { id: 11, available: false }] }),
  });
  const at = '2026-12-08T17:00:00Z';
  const check = (ids, previous = null) => summarizeCheck({ ok: true, report }, previous, at, ids);
  assert.equal(check(['10']).changes[0].kind, 'available');
  assert.equal(check(['10', '11']).summary.available, false);
  assert.equal(check(['12']).summary.available, null);
  const failed = summarizeCheck({ ok: false, error: 'timeout' }, null, at);
  const back = check(['10'], failed.summary);
  assert.equal(back.changes[0].kind, 'available');
  assert.deepEqual(check(['10'], back.summary).changes, []);
});
