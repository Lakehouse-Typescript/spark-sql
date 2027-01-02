import { build } from 'esbuild';
import { readdir, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

const entries = [
  'index',
  'error-catalog',
  'iceberg',
  'spark-connect',
  'spark-thrift',
];
const { outputFiles } = await build({
  entryPoints: entries.map(name => 'src/' + name + '.ts'),
  entryNames: '[name]',
  outdir: 'dist',
  bundle: true,
  splitting: true,
  packages: 'external',
  platform: 'neutral',
  format: 'esm',
  target: 'es2022',
  write: false,
});

const generated = new Set(outputFiles.map(file => file.path));
for (const path of await readdir('dist', { recursive: true })) {
  const file = resolve('dist', path);
  // Drop declarations left behind by a move into the shared engine.
  const staleType = path.endsWith('.d.ts') &&
    !existsSync(resolve('src', path.slice(0, -5) + '.ts'));
  if (staleType || (/\.js(?:\.map)?$/.test(path) && !generated.has(file))) {
    await rm(file);
  }
}
await Promise.all(outputFiles.map(file => writeFile(file.path, file.contents)));
