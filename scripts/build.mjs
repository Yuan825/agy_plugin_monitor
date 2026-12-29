import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const distDir = path.join(rootDir, 'dist');
fs.mkdirSync(distDir, { recursive: true });

await esbuild.build({
  entryPoints: [path.join(rootDir, 'src', 'server.mjs')],
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'cjs',
  outfile: path.join(distDir, 'server.cjs'),
  sourcemap: false,
  minify: true,
});

const uiJsResult = await esbuild.build({
  entryPoints: [path.join(rootDir, 'src', 'ui', 'app.mjs')],
  bundle: true,
  platform: 'browser',
  target: 'es2022',
  format: 'iife',
  write: false,
  minify: true,
});

const css = fs
  .readFileSync(path.join(rootDir, 'src', 'ui', 'styles.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\s+/g, ' ')
  .trim();

const html = `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/><title>Antigravity Observatory</title><style>${css}</style></head><body><div id="app"></div><script>${uiJsResult.outputFiles[0].text.replace(/<\/script/gi, '<\\/script')}</script></body></html>`;

fs.writeFileSync(path.join(distDir, 'app.html'), html, 'utf8');
console.log(
  `Built dist/server.cjs (${(fs.statSync(path.join(distDir, 'server.cjs')).size / 1024).toFixed(1)} KB) and dist/app.html (${(Buffer.byteLength(html, 'utf8') / 1024).toFixed(1)} KB)`
);
