import { registerSW } from 'virtual:pwa-register'
import { useInstall } from './install'
import { announceUpdate } from './update'
import { checkAppVersion, clearClientCaches } from './versionGate'

const CHECK_COOLDOWN_MS = 60_000
const CHECK_INTERVAL_MS = 30 * 60_000

let registered = false

export function registerUpdates() {
  if (registered) return
  registered = true
  let registration: ServiceWorkerRegistration | undefined
  // Boot just ran enforceLatestVersion(), so start the cooldown from registration time.
  let lastCheckAt = Date.now()
  const check = () => {
    if (document.visibilityState !== 'visible' || !navigator.onLine) return
    const now = Date.now()
    if (now - lastCheckAt < CHECK_COOLDOWN_MS) return
    lastCheckAt = now
    if (registration && !registration.installing) void registration.update().catch(() => {})
    void checkAppVersion().then((result) => {
      if (result.status === 'outdated') {
        announceUpdate(async () => {
          await clearClientCaches()
          location.reload()
        })
      }
    })
  }
  addEventListener('online', check)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') check()
  })
  // Visibility changes and reconnects already check; the timer only covers a tab left open all day.
  setInterval(check, CHECK_INTERVAL_MS)

  if ('serviceWorker' in navigator) {
    let hasController = !!navigator.serviceWorker.controller
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      // This tab already shows its own notice, so reload it as soon as it is controlled.
      if (useInstall.getState().update) {
        location.reload()
        return
      }
      // A first installation claims this page, which already runs the newest build.
      if (!hasController) {
        hasController = true
        return
      }
      // Another tab or skipWaiting activated a deployment: show the notice here and adopt it too.
      announceUpdate(async () => location.reload())
    })
  }
  const updateSW = registerSW({
    immediate: true,
    onRegisteredSW(_url, reg) {
      registration = reg
    },
    onNeedReload() {},
    onNeedRefresh() {
      announceUpdate(() => updateSW(true))
    },
  })
}
