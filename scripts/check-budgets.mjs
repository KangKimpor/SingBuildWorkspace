import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { gzipSync } from 'node:zlib'
import { createHash } from 'node:crypto'
const manifest = JSON.parse(await readFile('dist/.vite/manifest.json', 'utf8'))
const files = new Set()
function collect(key) {
  const entry = manifest[key]
  if (!entry || files.has(entry.file)) return
  files.add(entry.file)
  for (const stylesheet of entry.css || []) files.add(stylesheet)
  for (const dependency of entry.imports || []) collect(dependency)
}
for (const [key, entry] of Object.entries(manifest))
  if (entry.isEntry) collect(key)
let bytes = 0
for (const file of files)
  if (file.endsWith('.js'))
    bytes += gzipSync(await readFile(`dist/${file}`)).length
console.log(
  `Initial app JavaScript: ${(bytes / 1024).toFixed(1)} KiB gzip (limit 200 KiB).`,
)
assert(bytes < 200 * 1024, 'The app shell exceeds its JavaScript budget')
let cssBytes = 0
for (const file of files)
  if (file.endsWith('.css'))
    cssBytes += gzipSync(await readFile(`dist/${file}`)).length
console.log(`Initial app CSS: ${(cssBytes / 1024).toFixed(1)} KiB gzip (limit 15 KiB).`)
assert(cssBytes < 15 * 1024, 'Load view-specific styles with their routes instead of the app shell')
// The service worker precache (vite.config.ts globIgnores) must be self-consistent. A precached chunk
// whose static imports are left out cannot evaluate when the network drops, and costs a round trip on a
// slow one. A precached chunk that only left-out chunks import is downloaded on every update for nothing.
const sw = await readFile('dist/sw.js', 'utf8')
const precached = new Set([...sw.matchAll(/url:"([^"]+)"/g)].map((match) => match[1]))
assert(precached.size > 0, 'Could not read the precache list from dist/sw.js')
const missing = []
for (const entry of Object.values(manifest))
  if (precached.has(entry.file))
    for (const dependency of entry.imports || []) {
      const imported = manifest[dependency]
      if (imported && !imported.isEntry && !precached.has(imported.file)) missing.push(`${entry.file} imports ${imported.file}`)
    }
assert.deepEqual(missing, [], 'Precached chunks statically import chunks the precache leaves out: precache both or neither')
const reachable = new Set()
const reach = (key) => {
  const entry = manifest[key]
  if (!entry || reachable.has(entry.file) || !precached.has(entry.file)) return
  reachable.add(entry.file)
  for (const stylesheet of entry.css || []) reachable.add(stylesheet)
  for (const dependency of [...(entry.imports || []), ...(entry.dynamicImports || [])]) reach(dependency)
}
for (const [key, entry] of Object.entries(manifest)) if (entry.isEntry) reach(key)
const stranded = [...precached].filter((file) => /^assets\/.*\.(js|css)$/.test(file) && !reachable.has(file) && Object.values(manifest).some((entry) => entry.file === file || entry.css?.includes(file)))
assert.deepEqual(stranded, [], 'Precached chunks are only loaded by chunks the precache leaves out: add them to globIgnores')
console.log(`Precache: ${precached.size} entries, every precached chunk can load from it.`)
const html = await readFile('dist/index.html', 'utf8')
assert(!files.has(manifest['src/shell/AppShell.tsx'].file), 'Load the workspace shell after sign-in')
assert(!html.includes(`href="/${manifest['src/pages/Projects.tsx'].file}"`), 'Do not preload workspace routes on the sign-in page')
for (const preload of html.matchAll(/rel="modulepreload"[^>]*href="\/([^"]+)"/g)) {
  assert(preload[1].endsWith('.js'), 'Module preloads must reference built JavaScript')
  await readFile(`dist/${preload[1]}`)
}
const bootstrap = html.match(/<script id="theme-bootstrap">([\s\S]*?)<\/script>/)?.[1]
assert(bootstrap, 'Missing pre-paint theme bootstrap')
const hash = createHash('sha256').update(bootstrap).digest('base64')
const config = await readFile('vercel.json', 'utf8')
assert(config.includes(`sha256-${hash}`), 'Theme bootstrap does not match its CSP hash')
