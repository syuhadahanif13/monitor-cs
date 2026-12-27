// Production build: src/*.ts → dist/*.js (ESM), so the container runs plain JS with `node dist/index.js`
// instead of transpiling every file with tsx at startup.
// - Packages from node_modules stay external (loaded by Node as usual); only @rajaemas/shared, whose package
//   points at TypeScript source, is bundled in.
// - Code splitting: a dynamic import() of our own code becomes its own chunk, and heavy packages imported lazily
//   (exceljs, pdfkit, unpdf, qrcode) are only loaded on first use.
// - dist/ sits at the same depth as src/, so paths built from import.meta.url (../assets, ../sql/migrations,
//   ../../web/dist, ../crm-api) still point at the same folders.
import { build } from 'esbuild';
import fs from 'node:fs';

const pkg = JSON.parse(fs.readFileSync(new URL('./package.json', import.meta.url), 'utf8'));
const external = Object.keys(pkg.dependencies).filter((d) => d !== '@rajaemas/shared');

fs.rmSync(new URL('./dist', import.meta.url), { recursive: true, force: true });
await build({
  entryPoints: ['src/index.ts'],
  outdir: 'dist',
  bundle: true,
  splitting: true,
  format: 'esm',
  platform: 'node',
  target: 'node22',
  sourcemap: true,
  external: [...external, ...external.map((d) => `${d}/*`)],
  logLevel: 'info',
});
