import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { once } from 'node:events'
import http from 'node:http'
import { mkdtemp, readFile, writeFile, stat, readdir, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { demoServer } from '../examples/demo-app/server.mjs'
import { launch } from '../src/record.mjs'
import { installRedaction, scanPage } from '../src/redact.mjs'

const exec = promisify(execFile)
const fake = 'sk-' + 'synthetic-test-only123456789'
async function chromiumReady(t, recordingDir) {
  let b
  try {
    b = await launch()
    if (recordingDir) await b.newPage({ recordVideo: { dir: recordingDir } })
    return true
  }
  catch (error) {
    if (!/executable doesn't exist|error while loading shared libraries|ENOENT|dependencies/i.test(error.message)) throw error
    t.skip('Chromium or its bundled recorder is unavailable. Run npx playwright install chromium --with-deps.')
    return false
  } finally { await b?.close() }
}
async function cli(...args) {
  try {
    const { stdout, stderr } = await exec(process.execPath, ['bin/capture.mjs', ...args])
    return { code: 0, stdout, stderr }
  } catch (e) { return { code: e.code, stdout: e.stdout, stderr: e.stderr } }
}
test('built-in redaction self-test', async t => {
  if (!await chromiumReady(t)) return
  const result = await cli('redact-test')
  assert.equal(result.code, 0, result.stderr)
})
test('visible text excludes masked matches after injection and SPA updates', async t => {
  if (!await chromiumReady(t)) return
  const b = await launch()
  t.after(() => b.close())
  const c = await b.newContext()
  const { counts, findings } = await installRedaction(c, { inject: [{ text: fake, selector: 'main', position: 'prepend' }],
    selectors: ['.private'], patterns: [{ name: 'ticket', regex: 'TICKET-[0-9]+' }] })
  const p = await c.newPage()
  await p.route('**/*', r => r.fulfill({ contentType: 'text/html', body: '<main>Review</main><input><aside class="private">notes</aside><textarea></textarea><div id="extra"></div>' }))
  await p.goto('http://fixture.test')
  await p.evaluate(value => {
    const input = document.querySelector('input')
    input.value = value
    document.querySelector('textarea').placeholder = value
    const extra = document.querySelector('#extra')
    extra.title = value
    const text = document.createElement('p')
    text.textContent = 'TICKET-404'
    document.body.append(text)
  }, fake)
  await scanPage(p)
  assert.deepEqual(findings, [])
  // Independently inspect computed paint styles rather than trusting the report count.
  const covered = await p.evaluate(value => {
    const elements = [...document.querySelectorAll('input, textarea, .private, #extra')]
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
    while (walker.nextNode()) {
      if (walker.currentNode.data.includes(value)) elements.push(walker.currentNode.parentElement)
    }
    return elements.every(el => {
      const css = getComputedStyle(el)
      return el.hasAttribute('data-capture-redacted') && css.opacity === '1' &&
        css.filter.includes('blur(8px)') && css.webkitTextFillColor === 'rgba(0, 0, 0, 0)' &&
        css.color === css.webkitTextFillColor && css.caretColor === css.color && css.textShadow === 'none'
    })
  }, fake)
  assert.equal(covered, true)
  assert.ok(counts.openai >= 4)
  assert.equal(counts.ticket, 1)
  assert.equal(counts.selector, 1)
})

test('before-paint pass masks newly adjacent inline text after a stylesheet change', async t => {
  if (!await chromiumReady(t)) return
  const browser = await launch()
  t.after(() => browser.close())
  const context = await browser.newContext()
  const { findings } = await installRedaction(context)
  const page = await context.newPage()
  await page.route('**/*', route => route.fulfill({ contentType: 'text/html',
    body: '<style>code { display: block }</style><p>Use <code>API_</code>KEY=abc12345xyz here</p>' }))
  await page.goto('http://fixture.test')
  const masks = page.locator('[data-capture-redacted]')
  assert.equal(await masks.count(), 0)
  // Editing a CSS rule creates no mutation record. Inspect on the next frame,
  // before invoking the post-step scanner, so an emergency mask cannot pass.
  await page.evaluate(() => {
    document.styleSheets[0].cssRules[0].style.display = 'inline'
    return new Promise(resolve => requestAnimationFrame(() => resolve()))
  })
  assert.deepEqual(await masks.allTextContents(), ['API_', 'KEY=abc12345xyz'])
  await scanPage(page)
  assert.deepEqual(findings, [])
})

async function mediaFixture(t, server = demoServer()) {
  for (const tool of ['ffmpeg', 'ffprobe']) {
    try { await exec(tool, ['-version']) }
    catch (e) {
      if (e.code !== 'ENOENT') throw e
      t.skip(tool + ' missing. Install system ffmpeg.')
      return
    }
  }
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'capture-test-'))
  t.after(() => rm(tmp, { recursive: true, force: true }))
  if (!await chromiumReady(t, tmp)) return
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise(resolve => server.close(resolve)))
  return { tmp, url: 'http://127.0.0.1:' + server.address().port }
}
test('CLI records happy and HTTP error paths, renders a reel and publishes safe reports', async t => {
  const fixture = await mediaFixture(t)
  if (!fixture) return
  const { tmp, url } = fixture
  const config = JSON.parse(await readFile('examples/steps.example.json'))
  delete config.serve
  config.viewport = { width: 601, height: 361 }
  config.redact.inject = [{ selector: 'body', position: 'append', text: fake }]
  config.scenarios[1].steps[0].goto += '?credential=' + fake
  const file = path.join(tmp, 'steps.json')
  await writeFile(file, JSON.stringify(config))
  const result = await cli('run', file, '--url', url, '--out', tmp, '--sha', 'a1b2c3d4', '--branch', 'test/review')
  assert.equal(result.code, 0, result.stderr)
  assert.equal((result.stdout + result.stderr).includes(fake), false)
  const read = name => readFile(path.join(tmp, name), 'utf8')
  const report = JSON.parse(await read('report.json'))
  const redaction = JSON.parse(await read('redaction-report.json'))
  assert.deepEqual(report.scenarios.map(s => s.result), ['passed', 'passed'])
  assert.equal(report.sha, 'a1b2c3d4')
  assert.ok(report.scenarios[1].requests.some(r => r.status === 404))
  assert.ok(report.scenarios[1].steps.some(s => s.navigationStatus === 404))
  assert.ok(redaction.blurred > 0)
  assert.ok(redaction.scenarios.every(s => s.counts.openai > 0))
  assert.equal(redaction.leaks, 0)
  const outputs = (await Promise.all(['report.json', 'redaction-report.json', 'pr-snippet.md'].map(read))).join('')
  assert.equal(outputs.includes(fake), false)
  assert.equal(outputs.includes('?credential'), false)
  assert.match(outputs, /!\[demo\]\(demo\.gif\)/)
  for (const name of ['approve.mp4', 'missing.mp4', 'demo.gif', 'demo.mp4']) assert.ok((await stat(path.join(tmp, name))).size > 1000)
  assert.deepEqual((await readdir(path.join(tmp, 'stills'))).sort(), ['1.png', '2.png', '3.png'])
  const { stdout } = await exec('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', path.join(tmp, 'demo.mp4')])
  const { streams: [video], format } = JSON.parse(stdout)
  assert.equal(video.codec_name, 'h264')
  assert.equal(video.pix_fmt, 'yuv420p')
  assert.equal(video.r_frame_rate, '30/1')
  assert.equal(video.width % 2 + video.height % 2, 0)
  assert.ok(Number(format.duration) > 2 && Number(format.duration) < 30)
})
test('failed expectations and a visible match at scan time have distinct exit codes', async t => {
  // Scan in the same task as the insertion, before MutationObserver can run.
  const server = http.createServer((req, res) => res.writeHead(404, { 'Content-Type': 'text/html' }).end(
    '<h1>Review unavailable</h1>' + (req.url === '/scan-now' ? '<script>' +
    'document.querySelector("h1").append("SPLIT"); window.__captureScan()</script>' : '')))
  const fixture = await mediaFixture(t, server)
  if (!fixture) return
  const { tmp, url } = fixture
  const config = { name: 'Failure cases', baseUrl: url, viewport: { width: 360, height: 240 },
    scenarios: [{ id: 'expected', title: 'Missing', kind: 'error', steps: [{ goto: '/missing' }, { expectStatus: 200 }] }] }
  const file = path.join(tmp, 'steps.json')
  async function record(...options) {
    await writeFile(file, JSON.stringify(config))
    return (await cli('run', file, '--out', tmp, ...options)).code
  }
  assert.equal(await record(), 2)
  // Neither individual text node matches. Their adjacent visible text does.
  config.redact = { patterns: [{ name: 'split-test', regex: 'Review unavailableSPLIT' }] }
  config.scenarios[0].steps[1] = { expectStatus: 404 }
  config.scenarios[0].steps[0] = { goto: '/scan-now' }
  assert.equal(await record(), 3)
  const stats = JSON.parse(await readFile(path.join(tmp, 'redaction-report.json')))
  assert.equal(stats.leaks, 1)
  const [hit] = stats.scenarios[0].findings
  assert.deepEqual(Object.keys(hit).sort(), ['length', 'pattern', 'selector'])
  assert.equal(hit.pattern, 'split-test')
  assert.equal(await record('--no-redact-fail'), 0)
})


test('standalone still covers a sensitive field with a solid Playwright mask', async t => {
  const server = http.createServer((_, res) => res.writeHead(200, { 'Content-Type': 'text/html' }).end(
    '<input type="password" style="position:fixed;inset:0;width:100px;height:40px" value="test-only">'))
  const fixture = await mediaFixture(t, server)
  if (!fixture) return
  const file = path.join(fixture.tmp, 'still.png')
  const result = await cli('still', fixture.url, '--out', file)
  assert.equal(result.code, 0, result.stderr)
  const { stdout } = await exec('ffmpeg', ['-v', 'error', '-i', file, '-vf', 'crop=1:1:10:10',
    '-frames:v', '1', '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1'], { encoding: 'buffer' })
  assert.deepEqual([...stdout], [0x29, 0x34, 0x41])
})

test('every raw frame hides split assignments while adjacent documentation stays visible', async t => {
  const server = http.createServer((_, res) => res.writeHead(200, { 'Content-Type': 'text/html' }).end(
    '<style>body{font:16px sans-serif}#secret{color:red}#docs{color:blue}' +
    'input,textarea,canvas{width:85px;height:26px;vertical-align:top}' +
    'input,textarea::placeholder{color:red!important;-webkit-text-fill-color:red!important;text-shadow:1px 1px red}</style>' +
    '<p id="docs"><a>Sandbox secrets</a>: how each sandbox delivers credentials</p>' +
    '<p id="secret"><code>API_</code>KEY=abc12345xyz</p>' +
    '<input name="token" value="TEST ONLY" autofocus><textarea name="token" placeholder="TEST ONLY"></textarea>' +
    '<canvas></canvas><p id="wrap" style="width:180px;word-break:break-all;color:red">' + fake + '</p>' +
    '<script>const ctx=document.querySelector("canvas").getContext("2d");' +
    'ctx.fillStyle="red";ctx.fillRect(0,0,300,150);setTimeout(() => {' +
    'document.querySelector("#secret").innerHTML = "<i>pass</i>word=Hunter2!x"}, 100)</script>'))
  const fixture = await mediaFixture(t, server)
  if (!fixture) return
  const browser = await launch()
  t.after(() => browser.close())
  const size = { width: 320, height: 220 }
  const context = await browser.newContext({ viewport: size, recordVideo: { dir: fixture.tmp, size } })
  const { counts, findings } = await installRedaction(context, { selectors: ['canvas'] })
  const page = await context.newPage()
  const video = page.video()
  await page.goto(fixture.url)
  await page.waitForTimeout(450)
  assert.equal(await page.locator('#docs [data-capture-redacted], #docs[data-capture-redacted]').count(), 0)
  assert.deepEqual(await page.locator('#secret [data-capture-redacted]').allTextContents(), ['pass', 'word=Hunter2!x'])
  const samples = await page.locator('[data-capture-redacted]').evaluateAll(els =>
    els.flatMap(el => [...el.getClientRects()].map(box => ({
      x: Math.floor(box.x + box.width / 2), y: Math.floor(box.y + box.height / 2)
    }))))
  await scanPage(page)
  await context.close()
  assert.equal(counts.assignment, 2)
  assert.equal(findings.length, 0)
  const { stdout: pixels } = await exec('ffmpeg', ['-v', 'error', '-i', await video.path(), '-f', 'rawvideo',
    '-pix_fmt', 'rgb24', 'pipe:1'], { encoding: 'buffer', maxBuffer: 32 * 1024 * 1024 })
  assert.ok(pixels.length >= 2 * size.width * size.height * 3)
  let sawControl = false
  const frameBytes = size.width * size.height * 3
  for (let frame = 0; frame < pixels.length; frame += frameBytes) {
    let hasControl = false
    for (let i = frame; i < frame + frameBytes; i += 3) {
      const red = pixels[i], green = pixels[i + 1], blue = pixels[i + 2]
      if (red > green + 75 && red > blue + 75) assert.fail('A frame contained secret-colored pixels.')
      if (blue > red + 75 && blue > green + 75) hasControl = true
    }
    if (!hasControl) continue // Initial frames can precede navigation.
    sawControl = true
    for (const { x, y } of samples) {
      const i = frame + (y * size.width + x) * 3
      const rgb = pixels.subarray(i, i + 3)
      assert.ok(Math.min(...rgb) > 140 && Math.max(...rgb) < 225 && Math.max(...rgb) - Math.min(...rgb) < 12,
        'Expected a visible grey cue at ' + x + ', ' + y)
    }
  }
  assert.ok(sawControl, 'The visible control must appear in the recording.')
})
