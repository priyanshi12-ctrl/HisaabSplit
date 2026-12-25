// Minify the hand-written CSS that vite copies straight out of public/ (styles.css, patch.css).
// Both are fetched on every load, so the smaller they are the better; the sources stay readable.
// They stay two files, in this order, because the cascade depends on it: patch.css is the override
// layer and the link order in index.html is the only thing that keeps it winning.
import { readFileSync, writeFileSync } from 'node:fs';
import { transform } from 'esbuild';

for (const name of ['styles.css', 'patch.css']) {
  const file = new URL(`../dist/${name}`, import.meta.url);
  const src = readFileSync(file, 'utf8');
  const out = await transform(src, { loader: 'css', minify: true });
  writeFileSync(file, out.code);
  console.log(`${name} ${src.length} -> ${out.code.length} bytes`);
}
