import { build } from 'esbuild'
import { mkdir, copyFile } from 'node:fs/promises'

await mkdir('out', { recursive: true })
await Promise.all([
  build({ entryPoints: ['src/main.ts', 'src/preload.ts', 'src/tab-preload.ts', 'src/auth-preload.ts'], outdir: 'out', bundle: true, platform: 'node', format: 'cjs', external: ['electron'], target: 'node22', sourcemap: true }),
  build({ entryPoints: ['src/renderer.ts'], outfile: 'out/renderer.js', bundle: true, platform: 'browser', format: 'iife', target: 'chrome130', sourcemap: true }),
  ...['index.html', 'style.css', 'error.html'].map(file => copyFile(`src/${file}`, `out/${file}`))
])
