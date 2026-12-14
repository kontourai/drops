#!/usr/bin/env node
// Run separately as the Station operator. The plugin cannot grant itself
// unattended access. With no flag this only reads the effective settings.
import assert from 'node:assert/strict';

const flag = process.argv[2];
if (process.argv.length > 3 || (flag && !['--enable', '--disable'].includes(flag))) {
  throw new Error('Usage: node scripts/scheduled-checks.mjs [--enable|--disable]');
}
const token = process.env.STATION_TOKEN;
if (!token || !process.env.STATION_URL) throw new Error('Set STATION_URL and STATION_TOKEN for the selected Station.');
const base = new URL(process.env.STATION_URL);
if (base.protocol !== 'https:' && !(base.protocol === 'http:' && ['127.0.0.1', '[::1]', 'localhost'].includes(base.hostname))) {
  throw new Error('Use a loopback or HTTPS Station URL.');
}

const server = 'agent-plugin-ee4b22c88ecfb78ecd25849a';
const required = ['get', 'check', 'plan'].map((name) => `${server}_drops_${name}`);

async function request(path, body) {
  const response = await fetch(new URL(path, base), {
    method: body ? 'PUT' : 'GET',
    redirect: 'error',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const result = await response.json();
  if (!response.ok || !result.success) throw new Error(result.error || `Station returned HTTP ${response.status}`);
  return result.data;
}

async function readTools() {
  const agent = await request('/api/agents/drops');
  assert.equal(agent.plugin, 'drops', 'Expected a Drops-owned agent');
  assert.deepEqual(agent.toolsConfig?.mcpServers, [server], 'Review the installed Drops tool servers first');
  return agent.toolsConfig;
}

const tools = await readTools();
const before = tools.unattendedAutoApprove ?? [];
const after = flag === '--disable' ? before.filter((t) => !required.includes(t)) : [...new Set([...before, ...required])];
if (flag && JSON.stringify(before) !== JSON.stringify(after)) {
  await request('/agents/drops', { tools: { ...tools, unattendedAutoApprove: after } });
  assert.deepEqual((await readTools()).unattendedAutoApprove ?? [], after, 'Station did not retain the requested grants');
}
console.log(`Station ${base.origin} · Drops unattended permissions`);
for (const name of required) {
  console.log(`${(flag ? after : before).includes(name) ? 'approved' : 'absent'}  ${name}`);
}
