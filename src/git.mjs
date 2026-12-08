import { execFileSync } from 'node:child_process'
import { requireValue } from './config.mjs'
import { scrub } from './redact.mjs'

export function revision(repo, options, rules) {
  function git(...args) {
    try { return execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() }
    catch { return undefined }
  }
  const sha = options.sha ?? git('rev-parse', '--verify', 'HEAD') ?? 'uncommitted'
  requireValue(sha === 'uncommitted' || /^[a-f\d]{4,64}$/i.test(sha), 'Use a hexadecimal commit SHA.')
  const ref = options.branch ?? git('rev-parse', '--abbrev-ref', 'HEAD') ?? git('symbolic-ref', '--short', 'HEAD') ?? 'unknown'
  const branch = ref === 'HEAD' ? 'detached' : scrub(ref, rules)
  return { sha, shortSha: sha === 'uncommitted' ? sha : sha.slice(0, 8), branch }
}
