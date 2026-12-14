import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseAgentPluginManifest } from '@kontourai/station-shared/agent-plugin-manifest';
import { expect, test } from 'vitest';
import { AGENT, AGENT_ID, TOOL_PREFIX } from '../src/api';
import { components } from '../src/index';

const read = (p: string) => JSON.parse(readFileSync(fileURLToPath(new URL(`../${p}`, import.meta.url)), 'utf8'));
const plugin = read('plugin.json');
const mcp = read('mcp.json');
const agent = read('agents/drops/agent.json');
const station = plugin.extensions['io.kontourai.station'];

test("Station's own manifest parser accepts plugin.json without errors or warnings", () => {
  const reports: unknown[] = [];
  const parsed = parseAgentPluginManifest(plugin, (r) => reports.push(r));
  expect(reports).toEqual([]);
  expect(parsed?.stationExtension?.workspacePanes?.[0]?.renderer).toEqual({ kind: 'plugin-component', name: 'drops-workspace' });
});

test('the pane renderer, agent and MCP server ids line up across files', () => {
  expect(Object.keys(components)).toEqual([station.workspacePanes[0].renderer.name]);
  expect(station.agents).toEqual([{ slug: 'drops', source: './agents/drops/agent.json' }]);
  expect(AGENT).toBe(`${plugin.name}:${station.agents[0].slug}`);
  expect(AGENT_ID).toBe(station.agents[0].slug);

  // Station names a package MCP server agent-plugin-<sha256(plugin \0 server)[:24]>.
  const [serverName] = Object.keys(mcp.mcpServers);
  const serverId = `agent-plugin-${createHash('sha256').update(`${plugin.name}\0${serverName}`).digest('hex').slice(0, 24)}`;
  expect(TOOL_PREFIX).toBe(`${serverId}_`);
  expect(agent.tools.mcpServers).toEqual([serverId]);
  expect(mcp.mcpServers[serverName].args).toEqual(['${PLUGIN_ROOT}/server/drops-mcp.mjs']);
});

test('auto-approved tools exist; adding, changing and removing drops still ask', () => {
  const approved: string[] = agent.tools.autoApprove;
  const drops = approved.filter((t) => t.startsWith(TOOL_PREFIX)).map((t) => t.slice(TOOL_PREFIX.length));
  expect(drops.sort()).toEqual(['drops_check', 'drops_checkout_link', 'drops_get', 'drops_inspect', 'drops_list', 'drops_plan', 'drops_read_page', 'drops_readiness']);
  expect(approved.filter((t) => !t.startsWith(TOOL_PREFIX))).toEqual(['station-browser_browser_status']);
  expect(approved).not.toContain(`${TOOL_PREFIX}drops_remove`);
  expect(agent.tools.unattendedAutoApprove).toBeUndefined();
  expect(agent.prompt).toContain('Schedule missing steps');
  expect(agent.prompt).toMatch(/Never add to cart, check out/);
});

test('the shipped package needs nothing from npm at install time', () => {
  const pkg = read('package.json');
  expect(pkg.dependencies ?? {}).toEqual({});
  expect(pkg.devDependencies ?? {}).toEqual({});
  expect(pkg.files).toContain('server/drops-mcp.mjs');
});
