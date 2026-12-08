// Copies exactly what a Station install receives: the package's `files`, plus
// package.json, tsconfig.json and types (for Station's build step).
import { cpSync, existsSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = fileURLToPath(new URL('..', import.meta.url));

export function stagePlugin(target) {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  rmSync(target, { recursive: true, force: true });
  for (const entry of [...pkg.files, 'package.json', 'tsconfig.json', 'types']) {
    if (existsSync(join(root, entry))) cpSync(join(root, entry), join(target, entry), { recursive: true });
  }
  return target;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const target = resolve(root, process.argv[2] ?? 'out/station-drops');
  stagePlugin(target);
  console.log(`Install folder ready: ${target}\nIn Station: Apps › Library › Install plugin, and paste that path.`);
}
