// Builds the pane the way a Station install does: copy the plugin's shipped
// files into a fresh directory and run Station's own `buildPlugin` there
// (which runs `npm install` against the plugin's package.json, then esbuild).
// The bundle is copied back to dist/. A failure here is an install failure.
import { cpSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildPlugin } from '@kontourai/station-shared/build';
import { root, stagePlugin } from './stage.mjs';

const stage = mkdtempSync(join(tmpdir(), 'drops-install-'));
try {
  stagePlugin(stage);
  const started = Date.now();
  const result = await buildPlugin(stage);
  for (const warning of result.warnings ?? []) console.warn(warning);
  if (!result.built) throw new Error('buildPlugin built nothing');
  mkdirSync(join(root, 'dist'), { recursive: true });
  cpSync(join(stage, 'dist'), join(root, 'dist'), { recursive: true });
  console.log(`Built dist/bundle.js${result.cssPath ? ' and dist/bundle.css' : ''} in ${Date.now() - started} ms (staged install build)`);
} finally {
  rmSync(stage, { recursive: true, force: true });
}
