import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  buildCheckoutLink,
  classifyPage,
  detectPlatform,
  detectQueueSystem,
  DropStore,
  findDropTimes,
  planTriggers,
  zonedTimeToEpochMs,
} from '../../dist/index.js';

const NOW = Date.parse('2026-12-08T17:00:00Z');
const fixture = (name) => readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8');

test('wall time converts across DST: a gap moves forward, an overlap takes the earlier instant', () => {
  const ny = 'America/New_York';
  assert.equal(new Date(zonedTimeToEpochMs({ year: 2026, month: 12, day: 12, hour: 10, minute: 0 }, ny)).toISOString(), '2026-12-12T15:00:00.000Z');
  assert.equal(new Date(zonedTimeToEpochMs({ year: 2026, month: 7, day: 1, hour: 10, minute: 0 }, ny)).toISOString(), '2026-07-01T14:00:00.000Z');
  assert.equal(new Date(zonedTimeToEpochMs({ year: 2026, month: 3, day: 8, hour: 2, minute: 30 }, ny)).toISOString(), '2026-03-08T07:30:00.000Z');
  assert.equal(new Date(zonedTimeToEpochMs({ year: 2026, month: 11, day: 1, hour: 1, minute: 30 }, ny)).toISOString(), '2026-11-01T05:30:00.000Z');
  assert.equal(new Date(zonedTimeToEpochMs({ year: 2026, month: 12, day: 12, hour: 10, minute: 0 }, 'Asia/Tokyo')).toISOString(), '2026-12-12T01:00:00.000Z');
});

test('dated phrases, <time> elements and zones are read; a past month/day rolls to next year', () => {
  const times = findDropTimes(fixture('plain-announcement.html'), { now: NOW });
  assert.equal(times[0].at, '2027-03-18T17:00:00.000Z');
  assert.ok(times.every((t) => t.at === '2027-03-18T17:00:00.000Z'), 'the 7pm door time has no date and is ignored');
  assert.ok(times[0].evidence.excerpt.length > 0);
});

test('prose without a keyword ranks below structured data, and stale times are dropped', () => {
  const html = `<p>Our store moved on Jan 2, 2026 at 9am ET.</p>
    <script type="application/ld+json">{"@type":"Product","offers":{"availabilityStarts":"2026-12-20T18:00:00Z"}}</script>
    <p>We restock December 22 at 9:00 AM ET.</p>`;
  const times = findDropTimes(html, { now: NOW });
  assert.deepEqual(times.map((t) => [t.at, t.basis]), [
    ['2026-12-20T18:00:00.000Z', 'json-ld'],
    ['2026-12-22T14:00:00.000Z', 'text'],
  ]);
});

test('platform and waiting-room detection need evidence and say where it came from', () => {
  assert.equal(detectPlatform({ url: 'https://a.example', html: '<p>hello</p>' }).value, 'unknown');
  assert.equal(detectQueueSystem({ url: 'https://a.example', html: '<p>hello</p>' }), null);
  const bc = detectPlatform({ url: 'https://a.example', html: '<script src="https://cdn11.bigcommerce.com/s-x/stencil-utils.js"></script>' });
  assert.equal(bc.value, 'bigcommerce');
  const q = detectQueueSystem({ url: 'https://shop.queue-it.net/?c=shop&e=drop', html: '' });
  assert.deepEqual(q, { value: 'queue-it', evidence: [{ where: 'url', excerpt: 'https://shop.queue-it.net/?c=shop&e=drop' }] });
  const cf = detectQueueSystem({ url: 'https://a.example', html: '', headers: { 'CF-Waiting-Room': '1' } });
  assert.equal(cf?.value, 'cloudflare-waiting-room');
});

test('cart links follow each platform\'s public format and refuse odd input', () => {
  assert.equal(
    buildCheckoutLink('shopify', 'https://shop.example.com/products/x', [{ variantId: '11', quantity: 2 }, { variantId: '12', quantity: 1 }], { discountCode: 'LAUNCH' }).url,
    'https://shop.example.com/cart/11:2,12:1?storefront=true&discount=LAUNCH',
  );
  const direct = buildCheckoutLink('shopify', 'https://shop.example.com/products/x', [{ variantId: '11', quantity: 1 }], { straightToCheckout: true });
  assert.equal(direct.url, 'https://shop.example.com/cart/11:1');
  assert.equal(direct.lands, 'checkout');
  assert.equal(buildCheckoutLink('bigcommerce', 'https://b.example/p', [{ variantId: '77', quantity: 1 }]).url, 'https://b.example/cart.php?action=add&product_id=77&qty=1');
  assert.equal(buildCheckoutLink('magento', 'https://m.example/p', [{ variantId: '1', quantity: 1 }]), null);
  assert.throws(() => buildCheckoutLink('shopify', 'https://s.example/p', [{ variantId: '1/../x', quantity: 1 }]), /letters\/digits/);
  assert.throws(() => buildCheckoutLink('shopify', 'https://s.example/p', [{ variantId: '1', quantity: 0 }]), /quantity/);
});

test('queue pages are read for state, position and wait without acting', () => {
  const waiting = classifyPage({ url: 'https://shop.queue-it.net/?c=x', text: "You're now in line. Number in line: 4,210. Your estimated wait time is 15 minutes." });
  assert.equal(waiting.state, 'waiting-room');
  assert.equal(waiting.position, 4210);
  assert.equal(waiting.waitMinutes, 15);
  assert.match(waiting.headline, /position 4,210/);
  const near = classifyPage({ url: 'https://shop.queue-it.net/', text: 'Queue position: 1. Estimated wait time: 2 minutes' });
  assert.equal(near.position, 1);
  const ahead = classifyPage({ url: 'https://shop.queue-it.net/', text: '3 people ahead of you' });
  assert.match(ahead.headline, /3 ahead/);
  assert.equal(ahead.position, null);
  assert.equal(ahead.peopleAhead, 3);
  assert.equal(waiting.personsTurn, false);
  const early = classifyPage({ url: 'https://shop.queue-it.net/?c=x', text: 'The sale will start at 10:00 AM. You are early.' });
  assert.equal(early.state, 'pre-queue');
  const turn = classifyPage({ url: 'https://shop.example.com/products/x', text: 'Runner 9 $180 Size 9.5 Add to cart' });
  assert.equal(turn.state, 'available');
  assert.equal(turn.personsTurn, true);
  const check = classifyPage({ url: 'https://shop.example.com/', text: 'Please verify you are a human' });
  assert.equal(check.state, 'needs-person');
  assert.equal(check.personsTurn, true);
  assert.equal(classifyPage({ url: 'https://shop.example.com/checkouts/c/abc', text: 'Contact information' }).state, 'checkout');
});

test('T-minus triggers skip past steps and restocks have none', () => {
  const opens = Date.parse('2026-12-12T15:00:00Z');
  const all = planTriggers(opens, 'timed-queue', 10, NOW);
  assert.deepEqual(all.map((t) => [t.id, new Date(t.atMs).toISOString()]), [
    ['t-24h', '2026-12-11T15:00:00.000Z'],
    ['t-30m', '2026-12-12T14:30:00.000Z'],
    ['t-10m', '2026-12-12T14:50:00.000Z'],
    ['t-0', '2026-12-12T15:00:00.000Z'],
  ]);
  assert.deepEqual(planTriggers(opens, 'timed-queue', 10, opens - 20 * 60_000).map((t) => t.id), ['t-10m', 't-0']);
  assert.deepEqual(planTriggers(null, 'restock', 10, NOW), []);
});

test('the store keeps drops in one file, rebuilds plans on change and keeps history', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'drops-store-'));
  try {
    let now = NOW;
    const store = new DropStore(dir, () => now);
    const drop = await store.add({
      url: 'https://shop.example.com/products/runner-9-dune',
      name: 'Runner 9 "Dune"',
      kind: 'timed-queue',
      platform: 'shopify',
      queueSystem: 'queue-it',
      opensAt: '2026-12-12T10:00',
      timeZone: 'ET',
      items: [{ variantId: '4402', quantity: 1 }],
    });
    assert.equal(drop.opensAt, '2026-12-12T15:00:00.000Z');
    assert.equal(drop.timeZone, 'America/New_York');
    assert.equal(drop.checkout?.url, 'https://shop.example.com/cart/4402:1?storefront=true');
    assert.equal(drop.status, 'scheduled');
    assert.ok(drop.readiness.some((r) => r.id === 'shop-pay'));
    assert.equal(drop.triggers.length, 4);

    now += 60_000;
    await store.setReadiness(drop.id, 'card', 'ready');
    const moved = await store.update(drop.id, { opensAt: '2026-12-12T11:00', timeZone: 'America/New_York' });
    assert.equal(moved.opensAt, '2026-12-12T16:00:00.000Z');
    assert.equal(moved.readiness.find((r) => r.id === 'card')?.state, 'ready', 'readiness survives a time change');
    assert.equal(moved.checkout?.url, drop.checkout?.url);

    await store.record(drop.id, 'your-turn', 'Through the queue', 'your-turn');
    const reread = await new DropStore(dir, () => now).get(drop.id);
    assert.equal(reread?.status, 'your-turn');
    assert.deepEqual(reread?.timeline.map((e) => e.kind), ['created', 'your-turn']);

    await assert.rejects(store.add({ url: 'file:///etc/passwd', kind: 'restock' }), /http and https/);
    await assert.rejects(store.add({ url: 'https://x.example', kind: 'timed-queue', opensAt: 'soon' }), /Could not read the open time/);
    assert.equal(await store.remove(drop.id), true);
    assert.deepEqual(await store.list(), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a named US zone overrides the viewer zone on a numeric drop announcement', () => {
  const [time] = findDropTimes('Next drop Tues, 12/15/26 at 9am Central. Sorry, no pre-sale or waitlist.', {
    now: NOW, defaultTimeZone: 'America/Denver',
  });
  assert.equal(time.timeZone, 'America/Chicago');
  assert.equal(time.at, '2026-12-15T15:00:00.000Z');
  assert.equal(findDropTimes('Next drop July 15, 2027 at 9am Central Time', { now: NOW })[0].at, '2027-07-15T14:00:00.000Z');
});

test('saved checklists use current product-page instructions and preserve answers', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'drops-checklist-'));
  try {
    const store = new DropStore(dir, () => NOW);
    const drop = await store.add({
      url: 'https://shop.example.com/product',
      kind: 'timed-queue',
      opensAt: '2026-12-12T15:00:00Z',
    });
    await store.setReadiness(drop.id, 'card', 'ready');
    await store.setReadiness(drop.id, 'custom', 'ready', 'Remember this');
    const file = join(dir, 'drops.json');
    const data = JSON.parse(readFileSync(file, 'utf8'));
    data.drops[0].readiness.find((r) => r.id === 'session').label = 'Waiting room joined early';
    writeFileSync(file, JSON.stringify(data));
    const saved = await new DropStore(dir, () => NOW).get(drop.id);
    assert.equal(saved.readiness.find((r) => r.id === 'session').label, 'Product page open');
    assert.equal(saved.readiness.find((r) => r.id === 'card').state, 'ready');
    assert.deepEqual(saved.readiness.find((r) => r.id === 'custom'), {
      id: 'custom', label: 'custom', state: 'ready', detail: 'Remember this',
    });
    assert.deepEqual(saved.triggers, drop.triggers);
    assert.equal((await store.list())[0].id, drop.id);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
