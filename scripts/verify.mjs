#!/usr/bin/env node
/**
 * One-command quality gate with a pass/fail report.
 *
 *   corepack pnpm verify                 lint, typecheck, unit tests, production build
 *   corepack pnpm verify --coverage      unit tests with v8 coverage (totals in the report)
 *   corepack pnpm verify --e2e           also Playwright e2e (Chromium, 1 worker, reuses the build)
 *   corepack pnpm verify --e2e=nbc.spec.ts,phone.spec.ts   only those e2e specs
 *   corepack pnpm verify --only=lint,unit                  a subset of steps
 *
 * Every step runs even if an earlier one fails (except e2e, which needs the build), so one run
 * shows everything that is broken. Full logs and the report go to verify-results/
 * (summary.md, summary.json, <step>.log). The exit code is non-zero when any step fails.
 */
import { spawn } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'

const args = process.argv.slice(2)
const flag = (name) => args.find((a) => a === `--${name}` || a.startsWith(`--${name}=`))
const flagValue = (name) => flag(name)?.split('=')[1]
const coverage = Boolean(flag('coverage'))
const e2eSpecs = flagValue('e2e')?.split(',').filter(Boolean) ?? []
const onlyFlag = flag('only')
const only = onlyFlag ? (flagValue('only') ?? '').split(',').filter(Boolean) : undefined
const STEP_IDS = ['lint', 'typecheck', 'unit', 'build', 'e2e']
if (only && (only.length === 0 || only.some((id) => !STEP_IDS.includes(id)))) {
  console.error(`--only needs one or more of: ${STEP_IDS.join(', ')} (got "${flagValue('only') ?? ''}")`)
  process.exit(2)
}

// Not under test-results/: Playwright empties that folder when it starts.
const OUT = 'verify-results'
mkdirSync(OUT, { recursive: true })

const PRECACHE_BUDGET_KIB = 3072
const stripAnsi = (s) => s.replace(/\x1b\[[0-9;]*m/g, '').replace(/\r/g, '')
const pick = (text, re) => re.exec(text)?.[1]

/** @type {{ id: string, label: string, cmd: string, env?: Record<string,string>, needs?: string, summarize: (out: string) => string }[]} */
const steps = [
  {
    id: 'lint',
    label: 'Lint (oxlint)',
    cmd: 'corepack pnpm lint',
    summarize: (out) => {
      const found = pick(out, /(Found \d+ warnings? and \d+ errors?)/)
      return found ?? 'no findings'
    },
  },
  {
    id: 'typecheck',
    label: 'Typecheck (tsc -b)',
    cmd: 'corepack pnpm typecheck',
    summarize: (out) => {
      const errors = (out.match(/error TS\d+/g) ?? []).length
      return errors ? `${errors} type errors` : 'no type errors'
    },
  },
  {
    id: 'unit',
    label: coverage ? 'Unit tests + coverage (vitest)' : 'Unit tests (vitest)',
    cmd: coverage ? 'corepack pnpm test:coverage' : 'corepack pnpm test',
    // Drop the previous run's totals so a run that dies before writing coverage cannot report stale numbers.
    before: () => rmSync('coverage/coverage-summary.json', { force: true }),
    summarize: (out) => {
      const files = pick(out, /Test Files\s+(.+?)\n/)
      const tests = pick(out, /\n\s+Tests\s+(.+?)\n/)
      const failed = [...out.matchAll(/FAIL\s+(\S+\.test\.tsx?)(?: >[^\n]*)?/g)].map((m) => m[0].replace(/^FAIL\s+/, ''))
      let line = [tests && `tests: ${tests}`, files && `files: ${files}`].filter(Boolean).join(' · ')
      if (coverage && existsSync('coverage/coverage-summary.json')) {
        const t = JSON.parse(readFileSync('coverage/coverage-summary.json', 'utf8')).total
        line += ` · coverage lines ${t.lines.pct}% / branches ${t.branches.pct}% / functions ${t.functions.pct}%`
      }
      if (failed.length) line += `\n  failing: ${[...new Set(failed)].slice(0, 10).join('\n           ')}`
      return line || 'see log'
    },
  },
  {
    id: 'build',
    label: 'Production build (vite + PWA)',
    cmd: 'corepack pnpm build',
    summarize: (out) => {
      const precache = pick(out, /precache\s+(\d+ entries[^\n]*)/)
      const built = pick(out, /built in ([\d.]+m?s)/)
      // An empty precache means the service worker would ship nothing (see D-notes on the glob override).
      if (precache && /^0 entries/.test(precache)) throw new Error(`PWA precache is empty (${precache})`)
      // Every install and update downloads the whole precache. BlockNote 0.58's emoji data once added 3 MB here unnoticed.
      const kib = Number(pick(out, /precache\s+\d+ entries \(([\d.]+) KiB\)/))
      if (kib > PRECACHE_BUDGET_KIB) throw new Error(`PWA precache ${kib} KiB is over the ${PRECACHE_BUDGET_KIB} KiB budget: keep on-demand chunks out of it (vite.config.ts globIgnores)`)
      return [built && `built in ${built}`, precache && `precache ${precache}`].filter(Boolean).join(' · ') || 'see log'
    },
  },
]

if (flag('e2e') || only?.includes('e2e')) {
  const specs = e2eSpecs.map((s) => s.replace(/\\/g, '/')).map((s) => (s.startsWith('e2e/') ? s : `e2e/${s}`)).join(' ')
  steps.push({
    id: 'e2e',
    label: `E2E (Playwright, Chromium${specs ? `: ${specs}` : ''})`,
    cmd: `corepack pnpm exec playwright test --project=chromium --workers=1 ${specs}`.trim(),
    env: { PLAYWRIGHT_SKIP_BUILD: '1' },
    needs: 'build',
    // Once, a run exited after 1 s without printing anything; no test ran, so a second try is safe.
    retryIf: (out) => !out.trim(),
    summarize: (out) => {
      const counts = ['passed', 'failed', 'flaky', 'skipped', 'did not run']
        .map((k) => { const n = pick(out, new RegExp(`\\n\\s+(\\d+) ${k}`)); return n ? `${n} ${k}` : null })
        .filter(Boolean)
      const failed = [...out.matchAll(/^\s*(?:✘|x)\s+\d+\s+(.+?)(?:\s+\(\d|\n)/gm)].map((m) => m[1].trim())
      let line = counts.join(' · ') || pick(out, /^\s*(Error: .+)$/m) || 'see log'
      if (failed.length) line += `\n  failing: ${[...new Set(failed)].slice(0, 10).join('\n           ')}`
      return line
    },
  })
}

function exec(step) {
  return new Promise((resolve) => {
    const child = spawn(step.cmd, { shell: true, env: { ...process.env, FORCE_COLOR: '0', ...step.env } })
    let out = ''
    let spawnError = ''
    child.stdout.on('data', (d) => { out += d })
    child.stderr.on('data', (d) => { out += d })
    child.on('error', (err) => { spawnError = String(err.message ?? err) })
    child.on('close', (code, signal) => resolve({ text: stripAnsi(out), code, signal, spawnError }))
  })
}

/** How the process ended, for the log footer and for a step that printed nothing. */
const ending = ({ code, signal, spawnError }) =>
  [spawnError && `spawn error: ${spawnError}`, `exit code ${code ?? 'none'}`, signal && `signal ${signal}`].filter(Boolean).join(', ')

async function run(step) {
  step.before?.()
  const started = Date.now()
  let r = await exec(step)
  const log = [`$ ${step.cmd}`, '']
  let retried = ''
  if (r.code !== 0 && step.retryIf?.(r.text)) {
    retried = `retried once: first attempt printed nothing (${ending(r)})`
    log.push(r.text, `[verify] ${retried}`, '')
    r = await exec(step)
  }
  log.push(r.text, `[verify] ${ending(r)}`)
  writeFileSync(join(OUT, `${step.id}.log`), log.join('\n'))
  let detail
  let ok = r.code === 0 && !r.spawnError
  try { detail = step.summarize(r.text) } catch (err) { ok = false; detail = String(err.message ?? err) }
  if (!ok && !r.text.trim()) detail = `printed nothing (${ending(r)})`
  if (retried) detail += `\n  ${retried}`
  return { id: step.id, label: step.label, ok, code: r.code, signal: r.signal ?? undefined, retried: Boolean(retried), seconds: (Date.now() - started) / 1000, detail }
}

const results = []
for (const step of steps) {
  if (only && !only.includes(step.id)) continue
  const dep = step.needs && results.find((r) => r.id === step.needs)
  if (dep && !dep.ok) {
    results.push({ id: step.id, label: step.label, ok: false, skipped: true, seconds: 0, detail: `skipped: ${step.needs} failed` })
    continue
  }
  process.stdout.write(`▶ ${step.label} … `)
  const r = await run(step)
  results.push(r)
  process.stdout.write(`${r.ok ? 'PASS' : 'FAIL'} (${r.seconds.toFixed(1)}s)\n`)
}

const passed = results.length > 0 && results.every((r) => r.ok)
const when = new Date().toISOString()
const commit = await new Promise((resolve) => {
  const c = spawn('git rev-parse --short HEAD', { shell: true })
  let s = ''
  c.stdout.on('data', (d) => { s += d })
  c.on('close', () => resolve(s.trim() || 'unknown'))
})

const md = [
  `# Verify report: ${passed ? 'PASS' : 'FAIL'}`,
  '',
  `${when} · commit ${commit}${args.length ? ` · ${args.join(' ')}` : ''}`,
  '',
  '| Step | Result | Time | Details |',
  '| --- | --- | ---: | --- |',
  ...results.map((r) => `| ${r.label} | ${r.skipped ? 'SKIP' : r.ok ? 'PASS' : 'FAIL'} | ${r.seconds.toFixed(1)}s | ${r.detail.replace(/\|/g, '\\|').replace(/\n\s*/g, '<br>')} |`),
  '',
  `Logs: ${OUT.replace(/\\/g, '/')}/<step>.log`,
  '',
].join('\n')
writeFileSync(join(OUT, 'summary.md'), md)
writeFileSync(join(OUT, 'summary.json'), JSON.stringify({ passed, when, commit, args, results }, null, 2))

console.log('\n' + '─'.repeat(72))
for (const r of results) {
  const mark = r.skipped ? 'SKIP' : r.ok ? 'PASS' : 'FAIL'
  console.log(`${mark.padEnd(5)} ${r.label.padEnd(34)} ${`${r.seconds.toFixed(1)}s`.padStart(7)}  ${r.detail}`)
}
console.log('─'.repeat(72))
console.log(`${passed ? 'ALL CHECKS PASSED' : 'SOME CHECKS FAILED'} · report: ${join(OUT, 'summary.md')}`)
process.exit(passed ? 0 : 1)
