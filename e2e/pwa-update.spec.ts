import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { expect, test } from './workspace-test'

declare global {
  interface Window { workerRegistrationPaints: string[]; workerRegistrationHasWorkspace: boolean; skipUpdateCooldown: () => void }
}

const types: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json', '.woff2': 'font/woff2', '.png': 'image/png', '.webp': 'image/webp' }

/** Serves dist with no-store, so anything the page loads once the server is gone came from the service worker. */
async function serveDist() {
  const root = path.resolve('dist')
  const server = createServer(async (request, response) => {
    try {
      let file = new URL(request.url!, 'http://localhost').pathname
      if (!path.extname(file)) file = '/index.html'
      const resolved = path.resolve(root, `.${file}`)
      if (!resolved.startsWith(`${root}${path.sep}`)) throw new Error('Outside fixture')
      response.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' })
      response.end(await readFile(resolved))
    } catch {
      response.writeHead(404)
      response.end()
    }
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const stop = () => { server.closeAllConnections(); return new Promise<void>((resolve) => server.close(() => resolve())) }
  return { origin: `http://127.0.0.1:${(server.address() as { port: number }).port}`, stop }
}

test('every precached route chunk loads once the network is gone', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'One engine is enough for what the build put in the precache')
  const manifest: Record<string, { file: string; isDynamicEntry?: boolean }> = JSON.parse(await readFile('dist/.vite/manifest.json', 'utf8'))
  const precached = new Set([...(await readFile('dist/sw.js', 'utf8')).matchAll(/url:"([^"]+)"/g)].map((match) => match[1]))
  // Lazy routes and dialogs. D-145 queues Material List edits offline, which only helps if the route can open.
  const chunks = Object.values(manifest).filter((entry) => entry.isDynamicEntry && precached.has(entry.file)).map((entry) => `/${entry.file}`)
  expect(chunks).toContain(`/${manifest['src/mat/MaterialTracker.tsx']!.file}`)
  const { origin, stop } = await serveDist()
  let stopped = false
  try {
    await page.goto(origin)
    // clientsClaim: the worker controls the page only after its install step has filled the precache.
    await page.waitForFunction(() => !!navigator.serviceWorker.controller)
    await stop(); stopped = true
    const failed = await page.evaluate(async (chunks) => {
      const failures: string[] = []
      for (const url of chunks) await import(url).catch((error) => failures.push(`${url}: ${error}`))
      return failures
    }, chunks)
    expect(failed).toEqual([])
  } finally {
    await page.goto('about:blank')
    if (!stopped) await stop()
  }
})

test('first install is offline-ready and later updates apply automatically', async ({ page }) => {
  await page.addInitScript(() => {
    // Update checks wait 60 s after the last one (D-133); let the test move the page's clock past that cooldown.
    const now = Date.now.bind(Date)
    let offset = 0
    Date.now = () => now() + offset
    window.skipUpdateCooldown = () => { offset += 61_000 }
    const register = ServiceWorkerContainer.prototype.register
    ServiceWorkerContainer.prototype.register = function (...args) {
      window.workerRegistrationPaints = performance.getEntriesByType('paint').map((entry) => entry.name)
      window.workerRegistrationHasWorkspace = !!document.querySelector('main h1')
      return Reflect.apply(register, this, args)
    }
  })
  let revision = 1
  const root = path.resolve('dist')
  const types: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json', '.woff2': 'font/woff2', '.png': 'image/png' }
  const server = createServer(async (request, response) => {
    try {
      let file = new URL(request.url!, 'http://localhost').pathname
      if (!path.extname(file)) file = '/index.html'
      const resolved = path.resolve(root, `.${file}`)
      if (!resolved.startsWith(`${root}${path.sep}`)) throw new Error('Outside fixture')
      let content = await readFile(resolved)
      if (file === '/sw.js') content = Buffer.concat([content, Buffer.from(`\n// QA worker ${revision}`)])
      response.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' })
      response.end(content)
    } catch {
      response.writeHead(404)
      response.end()
    }
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address() as { port: number }
  try {
    await page.goto(`http://127.0.0.1:${address.port}`)
    await page.waitForFunction(() => !!navigator.serviceWorker.controller)
    expect(await page.evaluate(() => window.workerRegistrationHasWorkspace)).toBe(true)
    if (await page.evaluate(() => PerformanceObserver.supportedEntryTypes.includes('paint')))
      expect(await page.evaluate(() => window.workerRegistrationPaints)).toContain('first-contentful-paint')
    let loads = 0
    page.on('request', (request) => {
      if (request.isNavigationRequest() && request.resourceType() === 'document') loads++
    })
    // Exercise both the first-install session and a returning, already controlled tab.
    for (let attempt = 0; attempt < 2; attempt++) {
      revision++
      const reloaded = page.waitForEvent('domcontentloaded')
      // Returning to an open app or reconnecting must discover deployments (once the check cooldown has passed).
      await page.evaluate((event) => {
        window.skipUpdateCooldown()
        if (event === 'online') window.dispatchEvent(new Event('online'))
        else document.dispatchEvent(new Event('visibilitychange'))
      }, attempt === 0 ? 'visibilitychange' : 'online')
      await expect(page.getByRole('status').filter({ hasText: 'Update ready' })).toContainText('Reloading automatically…')
      expect(loads).toBe(attempt)
      // The notice is visible while the new worker activates, then the tab reloads itself.
      await reloaded
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
      await page.waitForFunction(() => !!navigator.serviceWorker.controller)
      expect(loads).toBe(attempt + 1)
    }
  } finally {
    await page.goto('about:blank')
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})

test('blocks loading when the running bundle is not the latest version or cannot be verified', async ({ page }) => {
  await page.route('**/version.json*', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ version: 'newer-deployment' }) }),
  )
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Update required', exact: true })).toBeVisible({ timeout: 10_000 })
  await expect(page.getByRole('button', { name: 'Reload latest version', exact: true })).toBeVisible()
  await expect(page.getByRole('navigation', { name: 'Main navigation' })).toHaveCount(0)

  await page.unroute('**/version.json*')
  await page.route('**/version.json*', (route) => route.abort())
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Latest version required', exact: true })).toBeVisible({ timeout: 10_000 })
  await expect(page.getByRole('button', { name: 'Try again', exact: true })).toBeVisible()
  await expect(page.getByRole('navigation', { name: 'Main navigation' })).toHaveCount(0)
})
