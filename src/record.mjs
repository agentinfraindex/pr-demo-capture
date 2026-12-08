import { chromium } from 'playwright'
import { mkdtemp, mkdir, copyFile, rename, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { startServer } from './serve.mjs'
import { revision } from './git.mjs'
import { httpUrl, PublicError } from './config.mjs'
import { installRedaction, scanPage, scrub } from './redact.mjs'
import { renderer } from './overlay.mjs'
import { assemble, encodeScenario, titleClip } from './ffmpeg.mjs'
import { snippet } from './snippet.mjs'

export function launch() {
  return chromium.launch({ executablePath: process.env.CAPTURE_CHROMIUM || undefined })
}
const now = () => performance.now() / 1000
const round = n => Number(n.toFixed(3))
const json = v => JSON.stringify(v, null, 2) + '\n'

function originOnly(url, rules) {
  try {
    const origin = new URL(url).origin
    return origin === 'null' ? '(local resource)' : scrub(origin, rules)
  } catch { return '(unknown origin)' }
}

async function perform(page, op, value, state, config) {
  switch (op) {
    case 'goto': {
      const response = await page.goto(httpUrl(value, config.baseUrl), { waitUntil: 'domcontentloaded' })
      if (response) state.status = response.status()
      break
    }
    case 'click': return page.locator(value).click()
    case 'hover': return page.locator(value).hover()
    case 'fill': return page.locator(value.selector).fill(value.value)
    case 'press': return page.keyboard.press(value)
    case 'wait': return page.waitForTimeout(value)
    case 'scroll': return page.evaluate(y => window.scrollBy(0, y), value)
    case 'expectStatus':
      if (state.status !== value) throw new Error('Navigation status mismatch.')
      break
    case 'expectText': {
      // Wait for async UI updates. Substring checks also work across inline markup.
      await page.waitForFunction(text => document.body?.innerText.includes(text), value, { timeout: 5000 })
      break
    }
  }
}

async function scenario(browser, config, s, tmp, signal) {
  const context = await browser.newContext({
    viewport: config.viewport, deviceScaleFactor: 1,
    recordVideo: { dir: tmp, size: config.viewport },
    acceptDownloads: false
  })
  try {
    const redaction = await installRedaction(context, config.redact)
    const start = now()
    const page = await context.newPage()
    const video = page.video()
    page.setDefaultTimeout(6000)
    page.setDefaultNavigationTimeout(20000)
    const elapsed = () => round(now() - start)
    const state = { status: null }
    const captions = []
    const result = { id: s.id, title: scrub(s.title, config.rules), kind: s.kind, result: 'passed', steps: [], console: [], requests: [] }
    function caption(text, start) {
      if (captions.length) captions.at(-1).end = start
      captions.push({ text: scrub(text, config.rules), start })
    }
    if (s.caption) caption(s.caption, 0)
    page.on('console', msg => {
      if (msg.type() === 'error') result.console.push({ type: 'error', origin: originOnly(msg.location().url, config.rules) })
    })
    page.on('pageerror', () => result.console.push({ type: 'pageerror' }))
    page.on('requestfailed', req => result.requests.push({ status: 'failed', url: originOnly(req.url(), config.rules) }))
    page.on('response', response => {
      const req = response.request()
      if (req.isNavigationRequest() && req.frame() === page.mainFrame()) state.status = response.status()
      if (response.status() >= 400) result.requests.push({ status: response.status(), url: originOnly(response.url(), config.rules) })
    })
    for (const [index, step] of s.steps.entries()) {
      signal?.throwIfAborted()
      const [[op, value]] = Object.entries(step)
      const timing = { index: index + 1, action: op, start: elapsed(), result: 'passed' }
      try {
        if (op === 'caption') caption(value, elapsed())
        else await perform(page, op, value, state, config)
      } catch {
        result.result = op.startsWith('expect') ? 'assertion-failed' : 'action-failed'
        timing.result = result.result
      }
      timing.end = elapsed()
      timing.navigationStatus = state.status
      result.steps.push(timing)
      await scanPage(page)
      if (result.result !== 'passed') break
    }
    await page.waitForTimeout(550)
    await scanPage(page)
    await context.close()
    return { result, captions, raw: await video.path(), redaction: { id: s.id, ...redaction } }
  } finally { await context.close() }
}

async function validateSelectors(browser, redact) {
  const page = await browser.newPage()
  try {
    await page.evaluate(selectors => {
      for (const selector of selectors) document.querySelector(selector)
    }, [...(redact.selectors || []), ...(redact.inject || []).map(item => item.selector || 'body')])
  } catch { throw new PublicError('Invalid CSS selector in redaction configuration.') }
  finally { await page.close() }
}

export async function run(config, args, signal) {
  const repo = path.resolve(args.repo || '.')
  const out = path.resolve(args.out || 'capture-out')
  const git = revision(repo, args, config.rules)
  const report = { name: config.name, ...git, date: new Date().toISOString(), scenarios: [] }
  const redaction = { blurred: 0, leaks: 0, scenarios: [] }
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'pr-demo-'))
  const server = startServer(config.command, process.cwd())
  let browser, stage
  const abort = () => { browser?.close().catch(() => {}) }
  signal?.addEventListener('abort', abort)
  try {
    await server.wait(config.waitUrl, signal)
    signal?.throwIfAborted()
    browser = await launch()
    await validateSelectors(browser, config.redact)
    const art = await renderer(browser, config.viewport)
    const title = path.join(tmp, 'title.png')
    await art.png('title', [report.name, git.shortSha + ' · ' + git.branch, report.date.slice(0, 10)], title)
    await titleClip(title, path.join(tmp, 'title.mp4'))
    const clips = ['title.mp4']
    await mkdir(out, { recursive: true })
    const stagingDir = path.join(out, '.capture-active')
    try { await mkdir(stagingDir, { mode: 0o700 }) }
    catch (error) {
      if (error.code === 'EEXIST') throw new PublicError('Output directory is in use or contains an interrupted run. Use a fresh --out directory.')
      throw error
    }
    stage = stagingDir
    await mkdir(path.join(stage, 'stills'))
    for (const [index, s] of config.scenarios.entries()) {
      const { result, captions, raw, redaction: stats } = await scenario(browser, config, s, tmp, signal)
      const stamp = path.join(tmp, 'stamp.png')
      await art.png('stamp', [s.kind.toUpperCase(), [git.shortSha, git.branch, result.title].join(' · ')], stamp)
      for (const [i, c] of captions.entries()) {
        c.file = path.join(tmp, 'caption-' + i + '.png')
        await art.png('caption', [c.text], c.file)
      }
      const clip = 'clip-' + index + '.mp4'
      result.duration = await encodeScenario({ raw, stamp, captions, viewport: config.viewport, trimStart: config.trimStart, output: path.join(tmp, clip) })
      clips.push(clip)
      await copyFile(path.join(tmp, clip), path.join(stage, s.id + '.mp4'))
      report.scenarios.push(result)
      redaction.scenarios.push(stats)
      redaction.blurred += Object.values(stats.counts).reduce((a, b) => a + b, 0)
      redaction.leaks += stats.findings.length
    }
    await art.close()
    await assemble(clips, tmp, stage, report.scenarios)
    const failed = report.scenarios.map(s => s.result)
    report.exitCode = redaction.leaks && !args['no-redact-fail'] ? 3 :
      failed.includes('action-failed') ? 1 : failed.includes('assertion-failed') ? 2 : 0
    report.redaction = { blurred: redaction.blurred, leaks: redaction.leaks, reviewRequired: true }
    await writeFile(path.join(stage, 'report.json'), json(report))
    await writeFile(path.join(stage, 'redaction-report.json'), json(redaction))
    await writeFile(path.join(stage, 'pr-snippet.md'), snippet(report, redaction))
    signal?.throwIfAborted()
    await mkdir(path.join(out, 'stills'), { recursive: true })
    const files = ['demo.mp4', 'demo.gif', 'pr-snippet.md', 'redaction-report.json',
      ...config.scenarios.map(s => s.id + '.mp4'), ...[1, 2, 3].map(n => 'stills/' + n + '.png'), 'report.json']
    for (const file of files) await rename(path.join(stage, file), path.join(out, file))
    return report
  } finally {
    signal?.removeEventListener('abort', abort)
    await Promise.allSettled([browser?.close(), server.stop()])
    await rm(tmp, { recursive: true, force: true })
    if (stage) await rm(stage, { recursive: true, force: true })
  }
}

export async function still(url, file) {
  const browser = await launch()
  try {
    const context = await browser.newContext()
    const { findings } = await installRedaction(context)
    const page = await context.newPage()
    await page.goto(httpUrl(url), { waitUntil: 'load' })
    await scanPage(page)
    await page.screenshot({ path: file, type: 'png', animations: 'disabled',
      mask: page.frames().map(frame => frame.locator('[data-capture-redacted]')), maskColor: '#293441' })
    return findings.length ? 3 : 0
  } finally { await browser.close() }
}
