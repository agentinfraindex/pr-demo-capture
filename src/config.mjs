import { readFile } from 'node:fs/promises'
import { compileRules, scrub } from './redact.mjs'

export class PublicError extends Error {}
export function requireValue(condition, message) {
  if (!condition) throw new PublicError(message)
}
const string = v => typeof v === 'string' && v.trim().length > 0
const object = v => v && typeof v === 'object' && !Array.isArray(v)
const keys = (v, allowed) => object(v) && Object.keys(v).every(key => allowed.includes(key))
const integer = (v, low, high) => Number.isInteger(v) && v >= low && v <= high

export function httpUrl(value, base) {
  let url
  try { url = new URL(value, base) } catch {}
  requireValue(url && ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password, 'Expected an HTTP(S) URL without credentials.')
  return url.href
}

export async function loadConfig(file, args) {
  let c
  try { c = JSON.parse(await readFile(file, 'utf8')) } catch { throw new PublicError('Cannot read or parse the steps JSON.') }
  requireValue(object(c) && string(c.name), 'Provide a nonempty demo name.')
  requireValue(keys(c, ['$schema', 'name', 'baseUrl', 'serve', 'waitUrl', 'viewport', 'trimStart', 'redact', 'scenarios']), 'Unknown configuration key. Check the steps schema.')
  if (object(c.serve)) requireValue(keys(c.serve, ['command', 'waitUrl']) && string(c.serve.command), 'Invalid serve object.')
  const baseUrl = httpUrl(args.url ?? c.baseUrl ?? args['wait-url'])
  const command = args.serve ?? (object(c.serve) ? c.serve.command : c.serve)
  requireValue(command === undefined || string(command), 'serve needs a shell command.')
  const waitUrl = httpUrl(args['wait-url'] ?? c.serve?.waitUrl ?? c.waitUrl ?? baseUrl)
  const viewport = c.viewport ?? { width: 1280, height: 720 }
  requireValue(keys(viewport, ['width', 'height']) && integer(viewport.width, 160, 4096) && integer(viewport.height, 120, 4096), 'Viewport must be 160–4096 px wide and 120–4096 px tall.')
  const trimStart = c.trimStart ?? 0.3
  requireValue(Number.isFinite(trimStart) && trimStart >= 0 && trimStart <= 10, 'trimStart must be 0–10 seconds.')
  const redact = c.redact ?? {}
  requireValue(keys(redact, ['patterns', 'selectors', 'inject']), 'Invalid redact object.')
  const { patterns = [], selectors = [], inject = [] } = redact
  requireValue(Array.isArray(patterns) && patterns.every(p => keys(p, ['name', 'regex']) && string(p.name) && /^[a-z][a-z0-9-]{0,30}$/.test(p.name) && string(p.regex)), 'Invalid extra redaction pattern.')
  let rules
  try { rules = compileRules(patterns) } catch { throw new PublicError('Invalid redaction regular expression.') }
  requireValue(new Set([...rules.map(r => r.name), 'sensitive-field', 'selector']).size === rules.length + 2, 'Pattern names must be unique.')
  requireValue(Array.isArray(selectors) && selectors.every(string), 'Expected an array of CSS selectors.')
  requireValue(Array.isArray(inject) && inject.every(i => keys(i, ['text', 'selector', 'position']) && string(i.text) && (i.selector === undefined || string(i.selector)) && [undefined, 'append', 'prepend'].includes(i.position)), 'Invalid test injection.')
  requireValue(Array.isArray(c.scenarios) && c.scenarios.length, 'Provide at least one scenario.')
  const ids = new Set(['demo'])
  for (const s of c.scenarios) {
    requireValue(object(s) && typeof s.id === 'string' && /^[a-z0-9][a-z0-9_-]{0,47}$/.test(s.id) && scrub(s.id, rules) === s.id && !ids.has(s.id), 'Scenario IDs must be unique, short, filename-safe labels. The ID demo is reserved.')
    requireValue(keys(s, ['id', 'title', 'kind', 'caption', 'steps']), 'Unknown scenario key.')
    ids.add(s.id)
    requireValue(string(s.title) && ['happy', 'error'].includes(s.kind) && (s.caption === undefined || string(s.caption)), 'Invalid scenario title, kind or caption.')
    requireValue(Array.isArray(s.steps) && s.steps.length, 'Each scenario needs steps.')
    for (const step of s.steps) {
      requireValue(object(step) && Object.keys(step).length === 1, 'Each step needs exactly one action.')
      const [[op, value]] = Object.entries(step)
      let valid = false
      if (['goto', 'click', 'hover', 'press', 'caption', 'expectText'].includes(op)) valid = string(value)
      if (op === 'goto' && valid) httpUrl(value, baseUrl)
      if (op === 'wait') valid = integer(value, 0, 300000)
      if (op === 'scroll') valid = integer(value, -100000, 100000)
      if (op === 'expectStatus') valid = integer(value, 100, 599)
      if (op === 'fill') valid = keys(value, ['selector', 'value']) && string(value.selector) && typeof value.value === 'string'
      requireValue(valid, 'Unknown action or invalid step value.')
    }
  }
  return { name: scrub(c.name, rules), baseUrl, command, waitUrl, viewport, trimStart, redact, rules, scenarios: c.scenarios }
}
