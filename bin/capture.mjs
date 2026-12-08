#!/usr/bin/env node
import { parseArgs } from 'node:util'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { loadConfig, PublicError, requireValue } from '../src/config.mjs'
import { run, still, launch } from '../src/record.mjs'
import { redactTest } from '../src/redact-self-test.mjs'

const help = `Usage:
  capture run <steps.json> [--url <baseUrl>] [--serve "<cmd>" --wait-url <url>]
              [--out <dir>] [--repo <dir>] [--sha <sha>] [--branch <name>] [--no-redact-fail]
  capture still <url> --out <file.png>
  capture check
  capture redact-test
  capture --help

run writes demo.mp4, demo.gif, scenario clips, three stills, reports and PR Markdown
to ./capture-out by default. --repo selects the checkout for the commit stamp.
--no-redact-fail changes the leak exit code only. Always inspect the media before sharing.
Exit codes: 0 success, 1 usage/runtime error, 2 failed expectation, 3 detected leak.`
const require = createRequire(import.meta.url)
async function check() {
  console.log('Node ' + process.version)
  console.log('Playwright ' + require('playwright/package.json').version)
  let ok = true
  for (const tool of ['ffmpeg', 'ffprobe']) {
    try {
      const version = execFileSync(tool, ['-version'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).match(/version ([\w.+-]+)/)?.[1]
      console.log(tool + ' ' + (version || '(found)'))
    } catch { console.log(tool + ' missing (install system ffmpeg).'); ok = false }
  }
  try {
    const browser = await launch()
    try { console.log('Chromium ' + browser.version()) } finally { await browser.close() }
  } catch { console.log('Chromium unavailable.'); ok = false }
  console.log('Install the matching browser and recorder with: npx playwright install chromium')
  return ok ? 0 : 1
}
async function main(argv) {
  if (!argv.length || argv.includes('--help') || argv.includes('-h')) { console.log(help); return argv.length ? 0 : 1 }
  const [command, ...rest] = argv
  const names = command === 'run' ? ['url', 'serve', 'wait-url', 'out', 'repo', 'sha', 'branch'] : command === 'still' ? ['out'] : []
  const options = Object.fromEntries(names.map(name => [name, { type: 'string' }]))
  if (command === 'run') options['no-redact-fail'] = { type: 'boolean' }
  let parsed
  try { parsed = parseArgs({ args: rest, options, allowPositionals: true }) }
  catch { throw new PublicError('Invalid options. See capture --help.') }
  const { values, positionals } = parsed
  requireValue(positionals.length === (['run', 'still'].includes(command) ? 1 : 0), 'Invalid arguments. See capture --help.')
  if (command === 'check') return check()
  if (command === 'redact-test') { await redactTest(); console.log('Redaction self-test passed.'); return 0 }
  if (command === 'still') {
    requireValue(values.out?.endsWith('.png'), 'Provide --out <file.png>.')
    return still(positionals[0], values.out)
  }
  requireValue(command === 'run', 'Unknown command. See capture --help.')
  const config = await loadConfig(positionals[0], values)
  const controller = new AbortController()
  const abort = () => controller.abort()
  process.once('SIGINT', abort)
  process.once('SIGTERM', abort)
  try {
    const report = await run(config, values, controller.signal)
    console.log('Wrote demo, stills, reports and PR snippet. ' + report.redaction.blurred +
      ' values blurred; ' + report.redaction.leaks + ' leaks. Review before attaching.')
    return report.exitCode
  } finally {
    process.off('SIGINT', abort)
    process.off('SIGTERM', abort)
  }
}
try { process.exitCode = await main(process.argv.slice(2)) }
catch (err) {
  // Browser call logs, server output, selectors and filesystem paths may contain credentials.
  console.error(err instanceof PublicError ? err.message : 'Capture failed. Check the environment with capture check and verify the app and output directory.')
  process.exitCode = 1
}
