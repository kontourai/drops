#!/usr/bin/env node
// End-to-end check against a RUNNING Station: install this plugin from a clean
// copy (what a git checkout holds), then drive it only through Station's API.
// Use an isolated instance, never your everyday one.
//
//   STATION_URL=http://127.0.0.1:3462 STATION_TOKEN=... node scripts/station-smoke.mjs
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const base = process.env.STATION_URL;
const token = process.env.STATION_TOKEN;
if (!base || !token) {
  console.error('Set STATION_URL and STATION_TOKEN for an isolated Station.');
  process.exit(2);
}
const root = fileURLToPath(new URL('..', import.meta.url));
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
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${text.slice(0, 400)}`);
  return json;
}
const step = (name) => console.log(`✓ ${name}`);
const tool = async (name, args) => (await api('POST', `/agents/${encodeURIComponent(AGENT)}/tools/${TOOL}${name}`, args)).response;

const stage = mkdtempSync(join(tmpdir(), 'drops-source-'));
try {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  for (const entry of [...pkg.files, 'package.json', 'tsconfig.json', 'types']) {
    if (existsSync(join(root, entry))) cpSync(join(root, entry), join(stage, entry), { recursive: true });
  }

  const preview = await api('POST', '/plugins/preview', { source: stage });
  assert.equal(preview.valid, true, JSON.stringify(preview).slice(0, 600));
  step(`preview valid; permissions ${JSON.stringify(preview.permissions?.required ?? [])}`);
  const installed = await api('POST', '/plugins/install', {
    source: stage,
    skip: [],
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
  step('listed in /plugins');

  const bundle = await fetch(`${base}/api/plugins/drops/bundle.js`, { headers: { authorization: `Bearer ${token}` } });
  assert.equal(bundle.status, 200);
  assert.match(await bundle.text(), /drops-workspace/);
  step('pane bundle served');

  const agents = (await (await fetch(`${base}/api/agents`, { headers: { authorization: `Bearer ${token}` } })).json()).data;
  const agent = agents.find((a) => a.slug === AGENT);
  assert.ok(agent, `agent listed (slugs: ${agents.map((a) => a.slug).join(', ')})`);
  assert.deepEqual(agent.toolsConfig.mcpServers, [TOOL.slice(0, -1), 'station-control']);
  step(`agent ${agent.slug} loaded with servers ${JSON.stringify(agent.toolsConfig?.mcpServers)}`);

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
  assert.equal(drop.checkout.url, 'https://shop.example.com/cart/4402:1?storefront=true');
  step(`drops_add through Station -> ${drop.id}`);

  const list = await tool('drops_list', {});
  assert.ok(list.some((d) => d.id === drop.id));
  step('drops_list round-trips through the tool route');

  const reading = await tool('drops_read_page', { id: drop.id, url: 'https://x.queue-it.net/?c=x', text: 'You are now in line. Number in line: 12.' });
  assert.equal(reading.state, 'waiting-room');
  step('drops_read_page classifies a waiting room');

  const { jobs } = await tool('drops_plan', { id: drop.id });
  assert.equal(jobs.length, 4);
  const job = jobs.at(-1);
  const created = await api('POST', '/scheduler/jobs', { ...job, name: `${job.name}-smoke`, agent: AGENT });
  step(`scheduler accepted a planned one-shot job: ${JSON.stringify(created).slice(0, 160)}`);
  const listed = await api('GET', '/scheduler/jobs');
  const all = listed.data ?? listed.jobs ?? listed;
  assert.ok(JSON.stringify(all).includes(`${job.name}-smoke`), 'job listed');
  await api('DELETE', `/scheduler/jobs/${encodeURIComponent(`${job.name}-smoke`)}`);
  step('job listed and deleted');

  const refused = await tool('drops_inspect', { url: 'http://127.0.0.1:1/' });
  assert.equal(refused.refused, true);
  assert.match(refused.message, /Could not read the page/);
  step('loopback URL refused inside Station');

  assert.deepEqual(await tool('drops_remove', { id: drop.id }), { removed: true });
  step('drops_remove');
  console.log('\nStation smoke passed.');
} finally {
  rmSync(stage, { recursive: true, force: true });
}
