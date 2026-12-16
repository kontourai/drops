import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { afterAll, beforeAll, expect, test } from 'vitest';

const fixture = (name: string) => readFileSync(fileURLToPath(new URL(`../packages/core/tests/fixtures/${name}`, import.meta.url)), 'utf8');
const productJson = JSON.parse(fixture('shopify-product.js.json'));

let store: Server;
let origin: string;
let dataDir: string;
let client: Client;
const requests: string[] = [];

async function call(name: string, args: Record<string, unknown> = {}) {
  const result = (await client.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean };
  const text = result.content[0]?.text ?? '';
  // Station hides isError text, so a refusal must be an ordinary result.
  expect(result.isError).toBeFalsy();
  // What Station's tool route hands the pane: the parsed first text block.
  const data = JSON.parse(text);
  return data?.refused ? { error: data.message } : data;
}

beforeAll(async () => {
  store = createServer((req, res) => {
    requests.push(req.url ?? '');
    if (req.url === '/products/runner-9-dune') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'x-shopid': '123' });
      res.end(fixture('shopify-product.html'));
    } else if (req.url?.startsWith('/products/guarded-shoe')) {
      res.writeHead(429, { 'content-type': 'text/html' });
      res.end('<html><body>Too many requests</body></html>');
    } else if (req.url === '/products/runner-9-dune.js') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(productJson));
    } else {
      res.writeHead(404);
      res.end();
    }
  });
  store.listen(0, '127.0.0.1');
  await once(store, 'listening');
  origin = `http://127.0.0.1:${(store.address() as { port: number }).port}`;
  dataDir = mkdtempSync(join(tmpdir(), 'drops-plugin-data-'));
  client = new Client({ name: 'drops-test', version: '1' });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [fileURLToPath(new URL('../server/drops-mcp.mjs', import.meta.url))],
      env: {
        PLUGIN_DATA: dataDir,
        DROPS_TEST_NOW: '2026-12-08T17:00:00Z',
        DROPS_TEST_LOOPBACK_ORIGINS: origin,
        PATH: process.env['PATH'] ?? '',
      },
    }),
  );
});

afterAll(async () => {
  await client?.close();
  store?.close();
  rmSync(dataDir, { recursive: true, force: true });
});

test('the bundled server lists every Drops tool', async () => {
  const { tools } = await client.listTools();
  expect(tools.map((t) => t.name).sort()).toEqual([
    'drops_add',
    'drops_check',
    'drops_checkout_link',
    'drops_get',
    'drops_inspect',
    'drops_list',
    'drops_plan',
    'drops_read_page',
    'drops_readiness',
    'drops_rehearse',
    'drops_remove',
    'drops_update',
    'station_update_check',
  ]);
  expect(tools.find((t) => t.name === 'drops_inspect')?.annotations?.readOnlyHint).toBe(true);
});

test('agentic setup: inspect, add with ids and time, plan scheduler jobs, watch the queue', async () => {
  const report = await call('drops_inspect', { url: `${origin}/products/runner-9-dune` });
  expect(report.platform.value).toBe('shopify');
  expect(report.queueSystem.value).toBe('queue-it');
  expect(report.product.variants.map((v: { id: string }) => v.id)).toEqual(['4401', '4402', '4403']);
  expect(report.times[0].at).toBe('2026-12-12T15:00:00.000Z');
  expect(report.checkoutPreview.url).toBe(`${origin}/cart/4401:1?storefront=true`);

  const { drop } = await call('drops_add', {
    url: `${origin}/products/runner-9-dune`,
    kind: 'timed-queue',
    opensAt: '2026-12-12T10:00',
    timeZone: 'ET',
    items: [{ variantId: '4402', quantity: 1 }],
  });
  expect(drop.name).toBe('Runner 9 "Dune"');
  expect(drop.platform).toBe('shopify');
  expect(drop.queueSystem).toBe('queue-it');
  expect(drop.opensAt).toBe('2026-12-12T15:00:00.000Z');
  expect(drop.checkout.url).toBe(`${origin}/cart/4402:1?storefront=true`);

  const { jobs } = await call('drops_plan', { id: drop.id });
  expect(jobs.map((j: { schedule: { timeMs: number } }) => new Date(j.schedule.timeMs).toISOString())).toEqual([
    '2026-12-11T15:00:00.000Z',
    '2026-12-12T14:30:00.000Z',
    '2026-12-12T14:50:00.000Z',
    '2026-12-12T15:00:00.000Z',
  ]);
  for (const job of jobs) {
    expect(job.agent).toBe('drops');
    expect(job.schedule).toMatchObject({ kind: 'at', deleteAfterRun: true });
    expect(job.prompt).toContain(drop.id);
    expect(job.prompt).toMatch(/never add to cart/i);
  }
  expect(jobs[2].prompt).toContain('browser_open');

  const waiting = await call('drops_read_page', {
    id: drop.id,
    url: 'https://example-supply.queue-it.net/?c=x&e=drop',
    text: "You're now in line. Number in line: 1,604. Your estimated wait time is 6 minutes.",
  });
  expect(waiting).toMatchObject({ state: 'waiting-room', position: 1604, waitMinutes: 6, personsTurn: false });
  const turn = await call('drops_read_page', { id: drop.id, url: `${origin}/products/runner-9-dune`, text: 'Runner 9 Size 9.5 Add to cart' });
  expect(turn.personsTurn).toBe(true);

  const saved = await call('drops_get', { id: drop.id });
  expect(saved.status).toBe('your-turn');
  expect(saved.timeline.map((e: { kind: string }) => e.kind)).toEqual(['created', 'page:waiting-room', 'page:available']);

  const list = await call('drops_list');
  expect(list).toEqual([
    expect.objectContaining({ id: drop.id, minutesUntilOpen: 5640, status: 'your-turn', checkoutUrl: `${origin}/cart/4402:1?storefront=true` }),
  ]);
});

test('a restock watch reports the change from sold out to in stock, once', async () => {
  const { drop } = await call('drops_add', { url: `${origin}/products/runner-9-dune`, kind: 'restock', items: [{ variantId: '4403', quantity: 1 }] });
  expect(drop.status).toBe('watching');
  const { jobs } = await call('drops_plan', { id: drop.id });
  expect(jobs).toEqual([expect.objectContaining({ schedule: { kind: 'every', everyMs: 600_000 } })]);

  expect((await call('drops_check', { id: drop.id })).changes).toEqual([]);
  const unrelated = structuredClone(productJson);
  unrelated.variants[0].available = true;
  const otherSize = await call('drops_check', { id: drop.id, page: { html: fixture('shopify-product.html'), productJson: JSON.stringify(unrelated) } });
  expect(otherSize.summary.available).toBe(false);
  expect(otherSize.changes.some((c: { kind: string }) => c.kind === 'available')).toBe(false);
  productJson.variants[2].available = true;
  const back = await call('drops_check', { id: drop.id });
  expect(back.changes.map((c: { kind: string }) => c.kind)).toEqual(['available']);
  expect(back.checkoutUrl).toBe(`${origin}/cart/4403:1?storefront=true`);
  expect((await call('drops_check', { id: drop.id })).changes).toEqual([]);
  expect((await call('drops_get', { id: drop.id })).status).toBe('live');
  const gone = await call('drops_check', { id: drop.id, page: { html: fixture('shopify-product.html'), productJson: JSON.stringify(unrelated) } });
  expect(gone.changes[0].kind).toBe('sold-out');
  expect((await call('drops_get', { id: drop.id })).status).toBe('watching');
});

test('a store that refuses servers: blocked with browser steps, then read from what the browser showed', async () => {
  const url = `${origin}/products/guarded-shoe`;
  const blocked = await call('drops_inspect', { url });
  expect(blocked).toMatchObject({ blocked: true, message: expect.stringContaining('429') });
  expect(blocked.readInBrowser[0]).toBe(`browser_open ${url}, then browser_snapshot. The person approves browser use; one "Allow the Station browser for this session" covers it.`);
  expect(blocked.partial.product.name).toBe('Guarded Shoe');

  const fetchedBefore = requests.length;
  const seen = await call('drops_inspect', {
    url: `${url}?variant=7788`,
    timeZone: 'ET',
    page: { title: 'Guarded Shoe – Example', text: fixture('shopify-snapshot.txt') },
  });
  expect(requests.length).toBe(fetchedBefore);
  expect(seen).toMatchObject({ selectedVariantId: '7788', platform: { value: 'shopify' }, kindGuess: 'timed-queue' });
  expect(seen.times[0].at).toBe('2026-12-12T15:00:00.000Z');
  expect(seen.checkoutPreview.url).toBe(`${origin}/cart/7788:1?storefront=true`);

  const { drop } = await call('drops_add', { url: `${url}?variant=7788`, kind: 'restock', items: [{ variantId: '7788', quantity: 1 }] });
  expect(drop).toMatchObject({ name: 'Guarded Shoe', platform: 'shopify' });
  const stock = await call('drops_check', { id: drop.id, page: { productJson: JSON.stringify({ variants: [{ id: 7788, available: true }] }) } });
  expect(stock.summary.available).toBe(true);
  const check = await call('drops_check', { id: drop.id });
  expect(check).toMatchObject({ blocked: true, checkoutUrl: `${origin}/cart/7788:1?storefront=true` });
  expect((await call('drops_get', { id: drop.id })).lastCheck.error).toContain('429');
  expect(await call('drops_list')).toContainEqual(expect.objectContaining({ id: drop.id, available: null }));
  const fromBrowser = await call('drops_check', { id: drop.id, url, page: { text: '- heading "Guarded Shoe"\n- button "Add to cart"' } });
  expect(fromBrowser.summary.error).toBeNull();
  await call('drops_remove', { id: drop.id });
});

test('bad input is refused with a message and nothing is fetched or saved', async () => {
  const before = requests.length;
  const refused = await call('drops_add', { url: `${origin}/x`, kind: 'timed-queue', opensAt: 'next week', platform: 'shopify', name: 'X' });
  expect(refused.error).toMatch(/Could not read the open time/);
  const link = await call('drops_checkout_link', { url: `${origin}/p`, platform: 'shopify', items: [{ variantId: '../admin', quantity: 1 }] });
  expect(link.error).toMatch(/letters\/digits/);
  expect(requests.length).toBe(before);
  const outside = await call('drops_inspect', { url: 'http://10.0.0.1/' });
  expect(outside.error).toMatch(/Could not read the page/);
  expect((await call('drops_list')).length).toBe(2);
});

test('a rehearsal checks the selected live variant once without consuming a release or updating stock', async () => {
  const {drop} = await call('drops_add', {
    url: origin + '/products/runner-9-dune', name:'Rehearsal', platform:'shopify',
    kind:'timed-queue', opensAt:'2026-12-12T15:00:00Z', items:[{variantId:'4402',quantity:1}],
    reminders:['preflight','open-session','confirm-queue'], wallet:'Apple Pay',
  });
  const before = await call('drops_plan', {id:drop.id});
  expect(before.jobs).toHaveLength(3);
  const {token,job} = await call('drops_rehearse', {id:drop.id});
  expect(job.prompt).toContain(token);
  expect(job.prompt).not.toContain(drop.id);
  expect(job.prompt).toMatch(/never add to cart/i);
  expect(await call('drops_rehearse',{id:drop.id})).toEqual({token,job});
  expect((await call('drops_check',{id:token,page:{text:'sold out'}})).error).toContain('fresh read');
  const start = requests.length;
  const result = await call('drops_check',{id:token});
  expect(result.available).toBe(productJson.variants.find((v:{id:number})=>String(v.id)==='4402').available);
  expect(result.scenarios.map((s:{passed:boolean})=>s.passed)).toEqual([true,true,true,true]);
  expect(result.issues).toEqual([]);
  expect(await call('drops_check',{id:token})).toEqual(result);
  expect(requests.slice(start)).toEqual(['/products/runner-9-dune','/products/runner-9-dune.js']);
  const saved = await call('drops_get',{id:drop.id});
  expect(saved.rehearsal.result).toEqual(result);
  expect(saved.lastCheck).toEqual(drop.lastCheck);
  expect(saved.timeline).toEqual(drop.timeline);
  expect(saved.status).toBe(drop.status);
  expect(await call('drops_plan',{id:drop.id})).toEqual(before);
  expect((await call('drops_rehearse',{id:drop.id,acknowledge:'wrong'})).error).toContain('changed');
  expect((await call('drops_rehearse',{id:drop.id,acknowledge:token})).rehearsal.acknowledgedAt).toBeTruthy();
  const next = await call('drops_update',{id:drop.id,opensAt:'2027-01-05T15:00:00Z'});
  expect(next.wallet).toBe('Apple Pay');
  expect(next.rehearsal).toBeUndefined();
  expect((await call('drops_check',{id:token})).error).toContain('expired');
  const after = await call('drops_plan',{id:drop.id});
  expect(after.jobs).toHaveLength(3);
  expect(after.jobs.some((j: {name:string})=>before.jobs.some((b:{name:string})=>j.name===b.name))).toBe(false);
  const maintain = await call('drops_update',{id:drop.id,maintain:true});
  expect(maintain.triggers.map((t:{id:string})=>t.id)).toEqual(['t-168h','t-72h','t-30m','t-10m','t-0']);
  const early = await call('drops_update', { id: drop.id, leadMinutes: 30 });
  expect(early.triggers.map((t: { id: string }) => t.id)).toEqual(['t-168h', 't-72h', 't-35m', 't-30m', 't-0']);
  const earlyPlan = await call('drops_plan', { id: drop.id });
  expect(new Set(earlyPlan.jobs.map((j: { name: string }) => j.name)).size).toBe(5);
},15000);

test('a blocked rehearsal records uncertainty without changing the prior stock baseline', async()=>{
  const {drop}=await call('drops_add',{name:'Blocked',platform:'shopify',kind:'restock',url:origin+'/products/guarded-shoe'});
  const {token}=await call('drops_rehearse',{id:drop.id});
  const result=await call('drops_check',{id:token});
  expect(result.issues).toContain('The store requires your browser.');
  expect(result.available).toBeNull();
  expect((await call('drops_get',{id:drop.id})).lastCheck).toBeNull();
},12000);

test('a checkout destination cannot be fetched as a rehearsal',async()=>{
  const {drop}=await call('drops_add',{name:'Cart',url:origin+'/cart/4402:1',platform:'shopify',kind:'restock'});
  const {token}=await call('drops_rehearse',{id:drop.id});
  const before=requests.length;
  expect((await call('drops_check',{id:token})).error).toContain('product page');
  expect(requests.length).toBe(before);
});

test('the offline update check detects a changed selection without revealing watches or contacting the store', async () => {
  const start = requests.length;
  const before = await call('station_update_check');
  const { drop } = await call('drops_add', {
    url: origin + '/products/runner-9-dune', name: 'Private choice', platform: 'shopify',
    kind: 'restock', items: [{ variantId: '4402', quantity: 1 }],
  });
  const result = await call('station_update_check');
  expect(result).toEqual({ version: '0.3.0', ok: true, count: before.count + 1, fingerprint: expect.stringMatching(/^[a-f0-9]{64}$/) });
  expect(await call('station_update_check')).toEqual(result);
  expect(await call('drops_get', { id: drop.id })).toEqual(drop);
  await call('drops_update', { id: drop.id, items: [{ variantId: '4401', quantity: 1 }] });
  expect((await call('station_update_check')).fingerprint).not.toEqual(result.fingerprint);
  expect(requests).toHaveLength(start);
});
