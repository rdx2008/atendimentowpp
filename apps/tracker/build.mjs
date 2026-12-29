import { build } from 'esbuild';
import { statSync } from 'node:fs';

await build({
  entryPoints: ['src/index.ts'],
  bundle: true,
  minify: true,
  format: 'iife',
  target: ['es2017', 'safari12'],
  outfile: 'dist/tracker.min.js',
  legalComments: 'none',
  logLevel: 'warning',
});

const size = statSync('dist/tracker.min.js').size;
console.log(`tracker.min.js: ${(size / 1024).toFixed(1)} KB`);
if (size > 20 * 1024) {
  console.error('O tracker passou de 20 KB — verifique importações acidentais (ex.: zod).');
  process.exit(1);
}
