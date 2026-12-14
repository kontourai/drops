// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test } from 'vitest';
import type { DropsApi, DropBrief, PlannedJob } from '../src/api';
import { DropsWorkspace } from '../src/DropsWorkspace';
import { host } from './stubs/station-sdk';
import { jobs as createdJobs, permissions } from './stubs/station-sdk-client';
import { materializeDrop } from '../packages/core/src/store';
import type { Drop } from '../packages/core/src/types';
import { inspectUrl, type InspectReport } from '../packages/core/src/inspect';

const NOW = Date.parse('2026-12-08T17:00:00Z');

const report: InspectReport = {
  url: 'https://shop.example.com/products/runner-9-dune',
  finalUrl: 'https://shop.example.com/products/runner-9-dune',
  status: 200,
  title: 'Runner 9',
  platform: { value: 'shopify', evidence: [] },
  queueSystem: { value: 'queue-it', evidence: [] },
  product: {
    name: 'Runner 9 "Dune"', url: '', handle: 'runner-9-dune', productId: '9001', currency: 'USD', image: 'https://cdn.example.com/runner.png', available: false,
    variants: [
      { id: '4401', title: '9', available: false, priceMinor: 18000, sku: null },
      { id: '4402', title: '9.5', available: false, priceMinor: 18000, sku: null },
    ],
  },
  selectedVariantId: '4401',
  pageState: 'not-yet',
  times: [{ at: '2026-12-12T15:00:00.000Z', epochMs: Date.parse('2026-12-12T15:00:00.000Z'), basis: 'json-ld', confidence: 0.95, evidence: { where: 'json-ld', excerpt: 'availabilityStarts: 2026-12-12T10:00:00-05:00' }, timeZone: 'America/New_York' }],
  kindGuess: 'timed-queue',
  checkoutPreview: null,
  notes: [],
};

function fakeApi() {
  const drops = new Map<string, Drop>();
  const calls: { op: string; args: unknown }[] = [];
  const brief = (d: Drop): DropBrief => ({ id: d.id, name: d.name, retailer: d.retailer, kind: d.kind, status: d.status, url: d.url, opensAt: d.opensAt, opensLocal: null, minutesUntilOpen: null, ready: `${d.readiness.filter((r) => r.state === 'ready').length}/${d.readiness.length}`, checkoutUrl: d.checkout?.url ?? null, available: null });
  const api: DropsApi = {
    list: async () => [...drops.values()].map(brief),
    get: async (id) => drops.get(id)!,
    inspect: async (url, timeZone) => { calls.push({ op: 'inspect', args: { url, timeZone } }); return report; },
    add: async (input) => { calls.push({ op: 'add', args: input }); const d = materializeDrop(input as never, NOW); drops.set(d.id, d); return { drop: d }; },
    remove: async (id) => ({ removed: drops.delete(id) }),
    check: async () => ({ changes: [] }),
    readiness: async (id, item, state) => {
      calls.push({ op: 'readiness', args: { id, item, state } });
      const d = drops.get(id)!;
      const next = { ...d, readiness: d.readiness.map((r) => (r.id === item ? { ...r, state } : r)) };
      drops.set(id, next);
      return next;
    },
    plan: async (id) => ({ jobs: drops.get(id)!.triggers.map((t): PlannedJob => ({ name: `drops-${id}-${t.id}`, displayName: t.summary, agent: 'drops', schedule: { kind: 'at', timeMs: t.atMs, deleteAfterRun: true }, prompt: 'p' })) }),
    schedule: async (jobs) => { calls.push({ op: 'schedule', args: jobs }); return jobs.length; },
  };
  return { api, calls, drops };
}

beforeEach(() => {
  host.toasts.length = 0;
  host.chats.length = 0;
});
afterEach(cleanup);

test('guided add: paste a URL, pick size and time, save; the plan is scheduled and the drop shows', async () => {
  const { api, calls } = fakeApi();
  render(<DropsWorkspace api={api} now={() => NOW} />);
  await screen.findByText('Nothing to watch yet.');

  fireEvent.click(screen.getByRole('button', { name: 'Add drop' }));
  fireEvent.change(screen.getByLabelText('Product or release page'), { target: { value: report.url } });
  fireEvent.change(screen.getByLabelText('Times are in'), { target: { value: 'America/New_York' } });
  fireEvent.click(screen.getByRole('button', { name: 'Look up' }));

  await screen.findByText('Waiting room: queue-it');
  expect(screen.getByText('shop.example.com')).toBeTruthy();
  expect(document.querySelector('.drops-pick img')).toBeNull();
  expect(calls[0]).toEqual({ op: 'inspect', args: { url: report.url, timeZone: 'America/New_York' } });
  expect((screen.getByRole('radio', { name: /Queue at a set time/ }) as HTMLInputElement).checked).toBe(true);
  expect(screen.getByText('“availabilityStarts: 2026-12-12T10:00:00-05:00”')).toBeTruthy();
  fireEvent.click(screen.getByRole('radio', { name: /9\.5/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Save and schedule' }));

  await screen.findByText(/is set\./);
  expect(screen.getByText('4 of 4 steps scheduled.')).toBeTruthy();
  expect(calls.find((c) => c.op === 'add')?.args).toMatchObject({
    url: report.finalUrl + '?variant=4402',
    kind: 'timed-queue',
    opensAt: '2026-12-12T15:00:00.000Z',
    timeZone: 'America/New_York',
    leadMinutes: 10,
    items: [{ variantId: '4402', quantity: 1 }],
    platform: 'shopify',
    queueSystem: 'queue-it',
  });
  expect((calls.find((c) => c.op === 'schedule')?.args as unknown[]).length).toBe(4);

  fireEvent.click(screen.getByRole('button', { name: 'Done' }));
  const hero = await screen.findByRole('heading', { level: 2, name: 'Runner 9 "Dune"' });
  expect(hero).toBeTruthy();
  expect(screen.getAllByText('3d 22h').length).toBeGreaterThan(0);
  expect(screen.getByRole('link', { name: 'Open filled cart' })).toHaveProperty('href', 'https://shop.example.com/cart/4402:1?storefront=true');
  expect(within(screen.getByRole('list', { name: 'Progress' })).getByText('Watch').closest('li')).toHaveProperty('ariaCurrent', 'step');
});

test('a store that refuses servers: choose the agent, or fill it in with a link that names the size', async () => {
  const { api, calls } = fakeApi();
  const refused = await inspectUrl('https://shop.example.com/products/runner-9-dune', {
    fetcher: async () => ({ ok: false, error: 'http-error (429): HTTP 429 from https://shop.example.com/products/runner-9-dune' }),
    now: () => NOW,
  });
  if (refused.ok || !refused.blocked) throw new Error('expected a blocked read');
  api.inspect = async () => refused.blocked!;
  render(<DropsWorkspace api={api} now={() => NOW} />);
  await screen.findByText('Nothing to watch yet.');

  const lookUp = async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Add drop' }));
    fireEvent.change(screen.getByLabelText('Product or release page'), { target: { value: 'https://shop.example.com/products/runner-9-dune' } });
    fireEvent.click(screen.getByRole('button', { name: 'Look up' }));
    await screen.findByText('This store only shows its pages to a browser.');
  };

  await lookUp();
  fireEvent.click(screen.getByRole('button', { name: /Let the agent read it/ }));
  expect(host.chats.at(-1)).toEqual({ agent: 'drops:drops', message: expect.stringContaining('Set up a drop: https://shop.example.com/products/runner-9-dune') });
  expect(screen.queryByText('This store only shows its pages to a browser.')).toBeNull();

  await lookUp();
  fireEvent.click(screen.getByRole('button', { name: /Fill it in myself/ }));
  fireEvent.change(screen.getByLabelText('Store link with your size picked'), { target: { value: 'https://shop.example.com/products/runner-9-dune?variant=4402' } });
  expect(screen.getByText('Variant 4402 · cart link ready')).toBeTruthy();
  fireEvent.change(screen.getByLabelText('Open time'), { target: { value: '2026-12-12T10:00' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save and schedule' }));
  await screen.findByText(/is set\./);
  expect(calls.find((c) => c.op === 'add')?.args).toMatchObject({
    name: 'Runner 9 Dune',
    kind: 'timed-queue',
    opensAt: '2026-12-12T10:00',
    items: [{ variantId: '4402', quantity: 1 }],
    platform: 'shopify',
  });
});

test('readiness chips cycle with one click and the agent box hands off to chat', async () => {
  const { api, calls, drops } = fakeApi();
  const { drop } = await api.add({ url: report.url, kind: 'timed-queue', opensAt: '2026-12-08T17:20:00Z', platform: 'shopify', items: [{ variantId: '4401', quantity: 1 }] });
  render(<DropsWorkspace api={api} now={() => NOW} />);
  const card = await screen.findByRole('button', { name: 'Card verified with your bank: To do. Change' });
  expect(screen.getByText('00:20:00')).toBeTruthy();
  expect(within(screen.getByRole('list', { name: 'Progress' })).getByText('Waiting room').closest('li')).toHaveProperty('ariaCurrent', 'step');
  fireEvent.click(card);
  await screen.findByRole('button', { name: 'Card verified with your bank: Ready. Change' });
  expect(calls.at(-1)).toEqual({ op: 'readiness', args: { id: drop.id, item: 'card', state: 'ready' } });
  expect(drops.get(drop.id)?.readiness.find((r) => r.id === 'card')?.state).toBe('ready');

  fireEvent.change(screen.getByLabelText('Describe a drop for the agent'), { target: { value: 'Runner 9 Dune size 9.5' } });
  fireEvent.click(screen.getByRole('button', { name: 'Set up with agent' }));
  expect(host.chats).toEqual([{ agent: 'drops:drops', message: 'Set up a drop: Runner 9 Dune size 9.5' }]);
});

test('the Station API layer calls owner-qualified tool names and creates scheduler jobs', async () => {
  const { stationApi, TOOL_PREFIX } = await import('../src/api');
  host.toolCalls.length = 0;
  createdJobs.length = 0;
  host.callTool = async (_agent, tool) => (tool.endsWith('drops_plan') ? { jobs: [{ name: 'j1' }, { name: 'j2' }] } : { refused: true, message: 'Could not read the page: timeout' });
  const api = stationApi('http://station.test/api');
  await expect(api.inspect('https://x.example')).rejects.toThrow('Could not read the page: timeout');
  const { jobs } = await api.plan('d1');
  expect(await api.schedule(jobs)).toBe(2);
  expect(host.toolCalls.map((c) => [c.agent, c.tool])).toEqual([
    ['drops', `${TOOL_PREFIX}drops_inspect`],
    ['drops', `${TOOL_PREFIX}drops_plan`],
  ]);
  expect(createdJobs).toEqual([
    { apiBase: 'http://station.test/api', body: { name: 'j1', notifyStart: false } },
    { apiBase: 'http://station.test/api', body: { name: 'j2', notifyStart: false } },
  ]);
  await act(async () => {});
});

test('a failed load is distinct from an empty watch list and refresh recovers the agent’s changes', async () => {
  const { api } = fakeApi();
  const list = api.list;
  api.list = async () => { throw new Error('Configuration changed'); };
  render(<DropsWorkspace api={api} now={() => NOW} />);
  expect((await screen.findByRole('alert')).textContent).toContain('Configuration changed');
  expect(screen.queryByText('Nothing to watch yet.')).toBeNull();
  api.list = list;
  await api.add({ url: report.url, name: 'From chat', kind: 'restock' });
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
  await screen.findByRole('heading', { name: 'From chat' });
  expect(screen.queryByRole('alert')).toBeNull();
  api.check = async () => ({ blocked: true, message: 'Store requires a browser.' });
  fireEvent.click(screen.getByRole('button', { name: 'Check now' }));
  await waitFor(() => expect(host.toasts.at(-1)).toMatchObject({ type: 'warning', message: expect.stringContaining('Watch with agent') }));
});

test('retry after a failed plan schedules the saved drop without adding it twice', async () => {
  const { api, calls } = fakeApi();
  const plan = api.plan;
  api.plan = async () => { throw new Error('Plan temporarily unavailable'); };
  render(<DropsWorkspace api={api} now={() => NOW} />);
  fireEvent.click(screen.getByRole('button', { name: 'Add drop' }));
  fireEvent.change(screen.getByLabelText('Product or release page'), { target: { value: report.url } });
  fireEvent.click(screen.getByRole('button', { name: 'Look up' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Save and schedule' }));
  expect((await screen.findByRole('alert')).textContent).toContain('Plan temporarily unavailable');
  expect(screen.queryByText(/is set\./)).toBeNull();
  api.plan = plan;
  fireEvent.click(screen.getByRole('button', { name: 'Retry scheduling' }));
  await screen.findByText('4 of 4 steps scheduled.');
  expect(calls.filter((c) => c.op === 'add')).toHaveLength(1);
});

test('manual setup reads the supplied link without fetching and rejects a size from another product', async () => {
  const { stationApi } = await import('../src/api');
  const api = stationApi('http://station.test');
  host.callTool = async (_agent, tool, args) => {
    if (tool.endsWith('drops_list')) return [];
    if (tool.endsWith('drops_inspect')) {
      expect(args).toMatchObject({ url: report.url, page: {} });
      return { ...report, product: { ...report.product, variants: [] }, selectedVariantId: null, times: [] };
    }
    throw new Error('Unexpected write');
  };
  render(<DropsWorkspace api={api} now={() => NOW} />);
  fireEvent.click(screen.getByRole('button', { name: 'Add drop' }));
  fireEvent.change(screen.getByLabelText('Product or release page'), { target: { value: report.url } });
  fireEvent.click(screen.getByRole('button', { name: 'Enter details manually' }));
  const link = await screen.findByLabelText('Store link with your size picked');
  fireEvent.change(link, { target: { value: report.url + '?variant=4402' } });
  expect(screen.getByText(/Variant 4402/)).toBeTruthy();
  fireEvent.change(link, { target: { value: report.url + '-other?variant=4411' } });
  fireEvent.change(screen.getByLabelText('Open time'), { target: { value: '2026-12-12T10:00' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save and schedule' }));
  expect((await screen.findByRole('alert')).textContent).toContain('link for this product');
});

test('scheduling reconciles a partial save and removal leaves edited and unrelated jobs alone', async () => {
  const { stationApi } = await import('../src/api');
  const apiBase = 'http://station.test';
  const api = stationApi(apiBase);
  const plans = ['first', 'second'].map((name) => ({
    name, agent: 'drops', displayName: name, prompt: 'Check this drop', schedule: { kind: 'every', everyMs: 600000 },
  }));
  host.callTool = async (_agent, tool) => tool.endsWith('drops_plan') ? { jobs: plans } : { removed: true };
  createdJobs.length = 0;
  createdJobs.push({ apiBase, body: { ...plans[1], prompt: 'edited' } });
  await expect(api.schedule(plans)).rejects.toThrow('1 of 2 steps confirmed');
  expect(createdJobs).toHaveLength(2);
  createdJobs.shift();
  await expect(api.schedule(plans)).resolves.toBe(2);
  expect(createdJobs.map((j) => j.body.name)).toEqual(['first', 'second']);
  createdJobs[0].body.enabled = false;
  await expect(api.schedule(plans)).rejects.toThrow('0 of 2 steps confirmed');
  createdJobs[1].body.prompt = 'edited';
  createdJobs.push({ apiBase, body: { ...plans[1], name: 'unrelated' } });
  await api.remove('test');
  expect(createdJobs.map((j) => j.body.name)).toEqual(['first', 'second', 'unrelated']);
  createdJobs[0].body.enabled = true;
  await api.remove('test');
  expect(createdJobs.map((j) => j.body.name)).toEqual(['second', 'unrelated']);
});

test('absent operator approvals leave the saved drop available for scheduling later', async () => {
  const { stationApi } = await import('../src/api');
  const api = stationApi('http://station.test');
  const { api: saved } = fakeApi();
  await saved.add({ name: 'Agent drop', url: report.url, kind: 'timed-queue', opensAt: report.times[0].at });
  const adapter = { ...saved, schedule: api.schedule };
  createdJobs.length = 0;
  permissions.scheduled = false;
  try {
    render(<DropsWorkspace api={adapter} now={() => NOW} />);
    const button = await screen.findByRole('button', { name: 'Schedule missing steps' });
    fireEvent.click(button);
    await waitFor(() => expect(host.toasts.at(-1)?.message).toContain('approve scheduled checks'));
    expect(createdJobs).toHaveLength(0);
    permissions.scheduled = true;
    fireEvent.click(button);
    await waitFor(() => expect(createdJobs).toHaveLength(4));
    expect(await screen.findByRole('heading', { name: 'Agent drop' })).toBeTruthy();
  } finally {
    permissions.scheduled = true;
  }
});

test('an agent reload retries local reads once and never replays a save', async () => {
  const { stationApi } = await import('../src/api');
  const api = stationApi('http://station.test');
  host.toolCalls.length = 0;
  host.callTool = async (_agent, tool) => {
    if (tool.endsWith('drops_list') && host.toolCalls.length === 2) return [];
    throw new Error('Tool call failed: Conflict');
  };
  await expect(api.list()).resolves.toEqual([]);
  await expect(api.get('test')).rejects.toThrow('Conflict');
  await expect(api.add({ url: report.url, kind: 'restock' })).rejects.toThrow('Conflict');
  expect(host.toolCalls.map((call) => call.tool.split('_').at(-1))).toEqual(['list', 'list', 'get', 'get', 'add']);
});

test('a failed recheck stops presenting the previous restock as available', async () => {
  const { api, drops } = fakeApi();
  const { drop } = await api.add({ name: 'Runner', url: report.url, kind: 'restock' });
  const check = { at: new Date(NOW).toISOString(), available: true, availableVariants: 1, opensAt: null, fingerprint: 'demo', error: null };
  drops.set(drop.id, { ...drop, status: 'live', lastCheck: check });
  render(<DropsWorkspace api={api} now={() => NOW} />);
  await screen.findByText('In stock');
  const current = () => screen.getByRole('list', { name: 'Progress' }).querySelector('[aria-current="step"]')?.textContent;
  expect(current()).toBe('Your turn');
  drops.set(drop.id, { ...drop, status: 'live', lastCheck: { ...check, error: 'Store refused this read.' } });
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
  await screen.findByText('Check failed');
  expect(screen.queryByText('In stock')).toBeNull();
  expect(screen.getByText('Store refused this read.')).toBeTruthy();
  expect(current()).toBe('Watch');
});

test('external agents use the Station MCP bridge and schedule in dedicated chats', async () => {
  const { stationApi, TOOL_PREFIX } = await import('../src/api');
  const { bridgeCalls } = await import('./stubs/station-sdk-client');
  const api = stationApi('http://station.test');
  const plan = { name: 'drops-test', displayName: 'Test', agent: 'drops', prompt: 'Read', schedule: {kind: 'every', everyMs: 600000} };
  host.toolCalls.length = 0;
  createdJobs.length = 0;
  permissions.external = true;
  try {
    await expect(api.list()).resolves.toEqual([]);
    expect(bridgeCalls.at(-1)).toEqual({
      url: 'http://station.test/integrations/' + TOOL_PREFIX.slice(0, -1) + '/ui/call',
      body: {tool: 'drops_list', arguments: {}},
    });
    expect(host.toolCalls).toHaveLength(0);
    await api.schedule([plan]);
    expect(createdJobs[0].body.target).toEqual({kind: 'dedicated', agent: 'drops'});
    await api.schedule([plan]);
    expect(createdJobs).toHaveLength(1);
    createdJobs[0].body.target = {kind: 'conversation', conversationId: 'changed'};
    await expect(api.schedule([plan])).rejects.toThrow('Review');
  } finally {
    permissions.external = false;
    createdJobs.length = 0;
  }
});

test('a planned release distinguishes missing jobs and requires confirmation to remove', async () => {
  const { api, drops } = fakeApi();
  await api.add({ name: 'Tracker', url: report.url, kind: 'timed-queue', opensAt: report.times[0].at });
  api.scheduled = async () => ({ total: 4, confirmed: 2, external: false });
  render(<DropsWorkspace api={api} now={() => NOW} />);
  await screen.findByText('2 of 4 scheduled');
  const remove = screen.getByRole('button', { name: 'Remove drop' });
  fireEvent.click(remove);
  expect(drops.size).toBe(1);
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(screen.queryByRole('group', {name: 'Confirm removal'})).toBeNull();
  fireEvent.click(remove);
  fireEvent.click(screen.getByRole('button', { name: 'Remove drop and matching steps' }));
  await screen.findByText('Nothing to watch yet.');
  expect(drops.size).toBe(0);
});
