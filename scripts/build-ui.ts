// Builds the pane the way a Station install does: copy the plugin's shipped
// files into a fresh directory and run Station's own `buildPlugin` there
// (which runs `npm install` against the plugin's package.json, then esbuild).
// The bundle is copied back to dist/. A failure here is an install failure.
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildPlugin } from '@kontourai/station-shared/build';

const root = fileURLToPath(new URL('..', import.meta.url));
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { files: string[] };
const stage = mkdtempSync(join(tmpdir(), 'drops-install-'));
try {
  for (const entry of [...pkg.files, 'package.json', 'tsconfig.json', 'types']) {
    if (existsSync(join(root, entry))) cpSync(join(root, entry), join(stage, entry), { recursive: true });
  }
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
