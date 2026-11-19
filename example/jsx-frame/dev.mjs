import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { serve } from '@hono/node-server'
import { build } from 'esbuild'

const dir = import.meta.dirname
const common = {
  absWorkingDir: dir,
  bundle: true,
  format: 'esm',
  jsx: 'automatic',
  logLevel: 'info',
}
await build({
  ...common,
  entryPoints: ['client.tsx'],
  outfile: 'dist/client.js',
  platform: 'browser',
})
await build({
  ...common,
  entryPoints: ['app.tsx'],
  outfile: 'dist/app.mjs',
  platform: 'node',
  external: ['node:*'],
})

const { default: app } = await import(pathToFileURL(path.join(dir, 'dist/app.mjs')).href)
const port = Number(process.env.PORT ?? 3000)
serve({ fetch: app.fetch, port })
console.log(`http://localhost:${port}`)
