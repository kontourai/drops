#!/usr/bin/env node
// End-to-end check against a RUNNING Station: install this plugin from a clean
// copy (what a git checkout holds), then drive it only through Station's API.
// Use an isolated instance, never your everyday one.
//
//   STATION_URL=http://127.0.0.1:3462 STATION_TOKEN=... node scripts/station-smoke.mjs
import assert from 'node:assert/strict';
import { root, stagePlugin } from './stage.mjs';
import { join } from 'node:path';

const base = process.env.STATION_URL;
const token = process.env.STATION_TOKEN;
if (!base || !token) {
  console.error('Set STATION_URL and STATION_TOKEN for an isolated Station.');
  process.exit(2);
}
const TOOL = 'agent-plugin-ee4b22c88ecfb78ecd25849a_';
const AGENT = 'drops';

// Plugin routes live under /api; agent tool and scheduler routes at the root.
async function api(method, path, body) {
  const res = await fetch(`${base}${path.startsWith('/plugins') ? '/api' : ''}${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { json = text; }
  if (!res.ok || json?.success === false) throw new Error(`${method} ${path} -> ${res.status} ${text.slice(0, 400)}`);
  return json;
}
const step = (name) => console.log(`✓ ${name}`);
const tool = async (name, args) => (await api('POST', `/agents/${encodeURIComponent(AGENT)}/tools/${TOOL}${name}`, args)).response;

// Station binds updates to the original source directory.
const stage = stagePlugin(join(root, 'out/station-drops'));
const pendingJobs = new Set();
const pendingDrops = new Set();
try {
  const preview = await api('POST', '/plugins/preview', { source: stage });
  assert.equal(preview.valid, true, JSON.stringify(preview).slice(0, 600));
  step(`preview valid; permissions ${JSON.stringify(preview.permissions?.required ?? [])}`);
  const installed = await api('POST', '/plugins/install', {
    source: stage,
    skip: [],
    // The SDK's callTool route requires a Station-engine agent.
    ...(preview.components.some((c) => c.type === 'agent' && c.id === AGENT && c.engine)
      ? { agentEngines: { [AGENT]: null } } : {}),
    ...(preview.installationRevision
      ? { expectedInstallation: preview.installationRevision, dataPolicy: 'preserve' } : {}),
    consent: {
      permissions: preview.permissions.required,
      contentDigest: preview.contentDigest,
      ...(preview.gitMetadata ? { gitMetadata: preview.gitMetadata } : {}),
      dependencies: [],
      ...(preview.grantRevision !== undefined ? { grantRevision: preview.grantRevision } : {}),
    },
  });
  step(`installed: ${JSON.stringify(installed).slice(0, 160)}`);

  const { plugins } = await api('GET', '/plugins');
  assert.ok(plugins.some((p) => p.name === 'drops'), 'drops is listed');
  assert.equal(plugins.find((p) => p.name === 'drops').installationReadiness.state, 'ready');
  step('listed and ready in /plugins');

  const pane = preview.manifest.workspacePanes[0];
  const { data: app } = await api('POST', '/api/me/layouts/from-plugin-pane', { plugin: 'drops', paneId: pane.id });
  assert.equal(app.config.plugin, 'drops');
  assert.deepEqual(app.config.tabs[0].component, pane.renderer);
  const saved = await api('GET', '/api/me/layouts/' + encodeURIComponent(app.slug));
  assert.equal(saved.data.id, app.id);
  step('personal app saved with the packaged renderer');

  const bundle = await fetch(`${base}/api/plugins/drops/bundle.js`, { headers: { authorization: `Bearer ${token}` } });
  assert.equal(bundle.status, 200);
  assert.match(await bundle.text(), /drops-workspace/);
  step('pane bundle served');

  const agents = (await api('GET', '/api/agents')).data;
  const agent = agents.find((a) => a.slug === AGENT);
  assert.ok(agent, `agent listed (slugs: ${agents.map((a) => a.slug).join(', ')})`);
  assert.ok(!agent.execution?.agentConnectionId, 'Choose the Station engine with a model connection for Drops');
  assert.deepEqual(agent.toolsConfig.mcpServers, [TOOL.slice(0, -1)]);
  const { healthy, checks } = await api('GET', '/agents/drops/health');
  assert.equal(healthy, true, JSON.stringify(checks));
  step(`agent ${agent.slug} loaded with servers ${JSON.stringify(agent.toolsConfig?.mcpServers)}`);

  const observed = await tool('drops_inspect', {
    url: 'https://shop.example.com/products/runner-9-dune?variant=4402',
    page: { title: 'Runner 9', text: 'Coming soon' },
  });
  assert.equal(observed.selectedVariantId, '4402');
  assert.equal(observed.platform.value, 'shopify');
  const added = await tool('drops_add', {
    url: 'https://shop.example.com/products/runner-9-dune',
    kind: 'timed-queue',
    name: 'Runner 9 "Dune"',
    platform: 'shopify',
    queueSystem: 'queue-it',
    opensAt: new Date(Date.now() + 2 * 86400_000).toISOString(),
    timeZone: 'America/New_York',
    items: [{ variantId: '4402', quantity: 1 }],
  });
  const drop = added.drop;
  pendingDrops.add(drop.id);
  assert.equal(drop.checkout.url, 'https://shop.example.com/cart/4402:1?storefront=true');
  step(`drops_add through Station -> ${drop.id}`);

  const list = await tool('drops_list', {});
  assert.ok(list.some((d) => d.id === drop.id));
  step('drops_list round-trips through the tool route');

  await tool('drops_readiness', { id: drop.id, item: 'card', state: 'ready' });
  const detail = await tool('drops_get', { id: drop.id });
  assert.equal(detail.readiness.find((item) => item.id === 'card').state, 'ready');
  const { jobs } = await tool('drops_plan', { id: drop.id });
  assert.equal(jobs.length, 4);
  const restock = (await tool('drops_add', {
    url: drop.url, name: 'Smoke restock', kind: 'restock', platform: 'shopify', items: drop.items,
  })).drop;
  pendingDrops.add(restock.id);
  const watch = (await tool('drops_plan', { id: restock.id })).jobs;
  assert.equal(watch.length, 1);
  assert.equal(watch[0].schedule.everyMs, 600_000);
  for (const job of [...jobs, ...watch]) {
    assert.equal(job.agent, AGENT);
    const created = await api('POST', '/scheduler/jobs', job);
    pendingJobs.add(created.data?.name ?? job.name);
    assert.equal(created.data?.name ?? job.name, job.name);
  }
  const listed = (await api('GET', '/scheduler/jobs')).data;
  for (const job of [...jobs, ...watch]) {
    const found = listed.find((j) => j.name === job.name);
    assert.equal(found?.agent, AGENT);
    assert.equal(found.prompt, job.prompt);
    assert.deepEqual(found.schedule, job.schedule);
  }
  step('one-shot jobs and repeating watch persisted with the right agent, prompt and schedule');

  const reading = await tool('drops_read_page', { id: drop.id, url: 'https://x.queue-it.net/?c=x', text: 'You are now in line. Number in line: 12.' });
  assert.equal(reading.state, 'waiting-room');
  assert.equal(reading.position, 12);
  assert.equal((await tool('drops_get', { id: drop.id })).status, 'in-queue');
  const turn = await tool('drops_read_page', { id: drop.id, url: drop.url, text: 'Add to cart' });
  assert.equal(turn.personsTurn, true);
  assert.equal((await tool('drops_get', { id: drop.id })).status, 'your-turn');
  step('waiting room and turn recorded');

  const refused = await tool('drops_inspect', { url: 'http://127.0.0.1:1/' });
  assert.equal(refused.refused, true);
  assert.match(refused.message, /Could not read the page/);
  step('loopback URL refused inside Station');
} finally {
  const cleanup = await Promise.allSettled([
    ...Array.from(pendingJobs, (name) => api('DELETE', '/scheduler/jobs/' + encodeURIComponent(name))),
    ...Array.from(pendingDrops, async (id) => assert.deepEqual(await tool('drops_remove', { id }), { removed: true })),
  ]);
  for (const result of cleanup) if (result.status === 'rejected') throw result.reason;
}
assert.ok((await api('GET', '/scheduler/jobs')).data.every((job) => !pendingJobs.has(job.name)));
assert.ok((await tool('drops_list', {})).every((drop) => !pendingDrops.has(drop.id)));
step('test jobs and drops removed');
console.log('Station smoke passed.');
