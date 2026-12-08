// Fold only the key names so the value test can distinguish mixed case from prose.
const assignmentKey = 'secret|token|password|api[ _-]?key|passwd'.replace(/[a-z]/g, c => '[' + c + c.toUpperCase() + ']')
const valueChar = String.raw`[^\s,;<>"']`
const hasDigitOrSymbol = String.raw`(?=${valueChar}*[0-9_+/=.\-])`
const hasMixedCase = String.raw`(?=${valueChar}*[a-z])(?=${valueChar}+[A-Z])`
const assignmentValue = String.raw`"[^"\r\n]{6,}"|'[^'\r\n]{6,}'|(?:${hasDigitOrSymbol}|${hasMixedCase})${valueChar}{8,}`

// Serialize pattern sources because Playwright init scripts run in a separate realm.
export const patterns = [
  ['anthropic', String.raw`\bsk-ant-[\w-]{8,}`],
  ['openai', String.raw`\bsk-[\w-]{12,}`],
  ['github', String.raw`\b(?:gh[po]_|github_pat_)[A-Za-z0-9_]{12,}`],
  ['aws', String.raw`\bAKIA[A-Z0-9]{16}\b`],
  ['slack', String.raw`\bxox[abpr]-[\w-]{8,}`],
  ['stripe', String.raw`\b(?:sk|pk|rk)_live_[A-Za-z0-9]{8,}`],
  ['google', String.raw`\bAIza[A-Za-z0-9_-]{20,}`],
  ['jwt', String.raw`\beyJ[\w-]+\.eyJ[\w-]+\.[\w-]+`],
  ['bearer', String.raw`\b[Bb][Ee][Aa][Rr][Ee][Rr][ \t]+[A-Za-z0-9._~+/=-]+`],
  ['email', String.raw`\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b`],
  ['private-ip', String.raw`\b(?:(?:10|127)(?:\.\d{1,3}){3}|192\.168(?:\.\d{1,3}){2}|172\.(?:1[6-9]|2\d|3[01])(?:\.\d{1,3}){2})\b`],
  ['assignment', String.raw`\b[\w-]*(?:${assignmentKey})[\w-]*["']?\s*[:=]\s*(?:${assignmentValue})`],
  ['long-token', String.raw`[A-Za-z0-9_+/-]{32,}={0,2}`]
].map(([name, regex]) => ({ name, regex }))

// Merge overlaps so an assignment containing a token never leaves a visible suffix.
export function findMatches(value, rules) {
  const hits = []
  for (const { name, expression } of rules) {
    for (const hit of value.matchAll(expression)) {
      if (hit[0].length) hits.push({ start: hit.index, end: hit.index + hit[0].length, name })
    }
  }
  hits.sort((a, b) => a.start - b.start || b.end - a.end)
  const merged = []
  for (const hit of hits) {
    const last = merged.at(-1)
    if (last && hit.start < last.end) last.end = Math.max(last.end, hit.end)
    else merged.push(hit)
  }
  return merged
}

export function compileRules(extra = []) {
  return [...patterns, ...extra].map(({ name, regex }) => ({
    name, expression: new RegExp(regex, 'g')
  }))
}

export function scrub(value, rules = compileRules()) {
  let result = ''
  let index = 0
  for (const hit of findMatches(value, rules)) {
    result += value.slice(index, hit.start) + '[redacted]'
    index = hit.end
  }
  return result + value.slice(index)
}

// This function and its two arguments are installed before page scripts in every frame.
function install(options, rules, matches) {
  const masked = 'data-capture-redacted'
  const hiddenTags = 'script,style,noscript,template,head'
  const sensitive = /secret|token|password|api[_-]?key|passwd|current-password|new-password|one-time-code/i
  const pending = Object.create(null)
  const roots = new WeakSet()
  const activeRoots = new Set()
  const cueFilters = new WeakMap()
  const cueId = 'capture-cue-' + Math.random().toString(36).slice(2)
  const cueFilter = 'opacity(0) url("#' + cueId + '") blur(8px)'
  const maskStyles = [
    ['transition-property', 'none'], ['animation-name', 'none'], ['filter', cueFilter],
    ['color', 'transparent'], ['-webkit-text-fill-color', 'transparent'],
    ['text-shadow', 'none'], ['caret-color', 'transparent'], ['border-radius', '3px'],
    // Clip the flood and blur to each inline fragment when a match wraps.
    ['mask', 'linear-gradient(black, black)'], ['box-decoration-break', 'clone']
  ]
  const find = text => matches(text, rules)
  let queued = false

  function count(name) {
    pending[name] = (pending[name] || 0) + 1
    if (queued) return
    queued = true
    queueMicrotask(() => {
      queued = false
      const batch = { ...pending }
      for (const key of Object.keys(batch)) delete pending[key]
      window.__captureCounts(batch).catch(() => {})
    })
  }

  // A flood paints the element's bounds without sampling its pixels. This also
  // covers placeholders, native controls, images and independently styled children.
  function ensureCue(root) {
    const parent = root === document ? document.documentElement : root
    if (!parent || !(root === document || root instanceof ShadowRoot)) return
    let svg = cueFilters.get(root)
    if (!svg) {
      const create = tag => document.createElementNS('http://www.w3.org/2000/svg', tag)
      svg = create('svg')
      svg.setAttribute('aria-hidden', 'true')
      svg.style.cssText = 'position:absolute!important;width:0!important;height:0!important;pointer-events:none!important'
      const filter = create('filter')
      filter.id = cueId
      for (const [key, value] of [['x', '0'], ['y', '0'], ['width', '100%'], ['height', '100%']]) filter.setAttribute(key, value)
      const flood = create('feFlood')
      flood.style.cssText = 'flood-color:rgb(90,90,90)!important;flood-opacity:.55!important'
      filter.append(flood)
      svg.append(filter)
      cueFilters.set(root, svg)
    }
    if (svg.parentNode !== parent) parent.append(svg)
  }

  function mask(el, name) {
    ensureCue(el.getRootNode())
    if (!el.hasAttribute(masked)) {
      el.setAttribute(masked, '')
      if (name) count(name)
    }
    if (getComputedStyle(el).display === 'contents') el.style.setProperty('display', 'inline-block', 'important')
    for (const [key, value] of maskStyles) {
      if (el.style.getPropertyValue(key) !== value || el.style.getPropertyPriority(key) !== 'important') {
        el.style.setProperty(key, value, 'important')
      }
    }
  }

  function field(el) {
    if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) return
    if (el.type === 'password' || sensitive.test([el.name, el.id, el.autocomplete].join(' '))) {
      mask(el, 'sensitive-field')
    } else {
      const hit = find(el.value)[0]
      if (hit) mask(el, hit.name)
    }
  }

  function inspect(node) {
    if (node.nodeType === Node.ELEMENT_NODE) {
      if (node.matches(hiddenTags)) return
      if (node.hasAttribute(masked)) {
        if (node.hasAttribute('title')) node.removeAttribute('title')
        mask(node, 'selector')
        return
      }
      field(node)
      for (const attr of ['title', 'alt', 'placeholder', 'value']) {
        const hit = find(node.getAttribute(attr) || '')[0]
        if (hit) {
          mask(node, hit.name)
          // Native tooltips can extend outside the element's composited layer.
          if (attr === 'title') node.removeAttribute(attr)
        }
      }
      if (node.shadowRoot) observe(node.shadowRoot)
      if (node.hasAttribute(masked)) return
    }
    for (const child of [...node.childNodes]) inspect(child)
  }

  function applySelectors(root) {
    for (const selector of options.selectors) {
      for (const el of root.querySelectorAll(selector)) {
        if (!cueFilters.get(root)?.contains(el)) mask(el, 'selector')
      }
    }
  }
  function observe(root) {
    if (activeRoots.has(root)) return
    activeRoots.add(root)
    if (roots.has(root)) {
      inspect(root)
      return
    }
    roots.add(root)
    new MutationObserver(records => {
      applySelectors(root)
      for (const record of records) {
        if (record.type === 'childList') {
          for (const node of record.addedNodes) if (node.isConnected) inspect(node)
        } else if (record.target.isConnected) inspect(record.target)
      }
      maskInlineRuns()
    }).observe(root, { subtree: true, childList: true, attributes: true, characterData: true })
    applySelectors(root)
    inspect(root)
  }
  const attach = Element.prototype.attachShadow
  Element.prototype.attachShadow = function (init) {
    const root = attach.call(this, init)
    if (init.mode === 'open') observe(root)
    return root
  }
  for (const proto of [HTMLInputElement.prototype, HTMLTextAreaElement.prototype]) {
    const desc = Object.getOwnPropertyDescriptor(proto, 'value')
    Object.defineProperty(proto, 'value', { ...desc, set(value) {
      desc.set.call(this, value)
      field(this)
    } })
  }
  for (const event of ['input', 'change']) {
    document.addEventListener(event, e => field(e.composedPath()[0]), true)
  }
  observe(document)
  // Autofill, setRangeText(), and selectors such as :focus can change without
  // attribute mutations. Recheck these surfaces during rendering as well.
  function beforePaint() {
    for (const root of activeRoots) {
      if (root.host && !root.host.isConnected) {
        activeRoots.delete(root)
        continue
      }
      if (cueFilters.has(root)) ensureCue(root)
      applySelectors(root)
      for (const el of root.querySelectorAll('input,textarea')) field(el)
    }
    maskInlineRuns()
    requestAnimationFrame(beforePaint)
  }
  requestAnimationFrame(beforePaint)

  // Group adjacent inline text, including nested markup. Keep node offsets inside
  // the page so only the structural location and length of a leak cross the boundary.
  function locationOf(el) {
    const parent = el.parentNode
    if (el === document.documentElement) return ':root'
    const segment = '*:nth-child(' + ([...parent.children].indexOf(el) + 1) + ')'
    if (parent instanceof ShadowRoot) return locationOf(parent.host) + ' >> ' + segment
    return locationOf(parent) + ' > ' + segment
  }
  function maskPart(run, hit, name) {
    // Form values, option text and SVG glyphs need an element mask.
    if (!run.node || run.el.namespaceURI !== 'http://www.w3.org/1999/xhtml' || run.el.closest('textarea,option')) {
      mask(run.el.closest('select') || run.el, name)
      return
    }
    const start = Math.max(0, hit.start - run.start)
    const end = Math.min(run.text.length, hit.end - run.start)
    const span = document.createElement('span')
    span.textContent = run.text.slice(start, end)
    // Leave the unprocessed suffix in its original node for later hits.
    run.node.before(run.text.slice(run.consumed, start), span)
    mask(span, name)
    run.node.data = run.text.slice(end)
    run.consumed = end
  }

  // Keep already masked fragments in the run. A later mutation can extend a
  // previously masked prefix, and the new suffix still needs protection.
  function maskInlineRuns(findings) {
    let runs = []
    let length = 0
    function append(text, el, node, covered) {
      if (!text.length) return
      runs.push({ text, el, node, covered, start: length, consumed: 0 })
      length += text.length
    }
    function flush() {
      if (!length) return
      const hits = find(runs.map(run => run.text).join(''))
      let index = 0
      for (const hit of hits) {
        while (runs[index].start + runs[index].text.length <= hit.start) index++
        let first = true
        for (let i = index; i < runs.length && runs[i].start < hit.end; i++) {
          const run = runs[i]
          if (run.covered) continue
          if (first && findings) findings.push({ pattern: hit.name, selector: locationOf(run.el), length: hit.end - hit.start })
          maskPart(run, hit, first ? hit.name : null)
          first = false
        }
      }
      runs = []
      length = 0
    }
    function visit(node, covered = false) {
      if (node.nodeType !== Node.ELEMENT_NODE || node.matches(hiddenTags)) return
      const css = getComputedStyle(node)
      if (css.display === 'none' || (css.opacity === '0' && !node.hasAttribute(masked))) return
      covered ||= node.hasAttribute(masked) && css.filter === cueFilter
      const boundary = !(css.display.startsWith('inline') || css.display === 'contents') || node.localName === 'br'
      if (boundary) flush()
      if (node.matches('input,textarea') && css.visibility === 'visible') {
        append(node.value, node, null, covered)
      }
      const children = node.shadowRoot?.childNodes ||
        (node.localName === 'slot' && node.assignedNodes().length ? node.assignedNodes() : node.childNodes)
      for (const child of [...children]) {
        if (child.nodeType === Node.TEXT_NODE) {
          if (css.visibility === 'visible') append(child.data, node, child, covered)
        } else visit(child, covered)
      }
      if (boundary) flush()
    }
    if (document.documentElement) visit(document.documentElement)
    flush()
  }
  async function verify() {
    const hits = []
    maskInlineRuns(hits)
    // Deliver before this document is replaced by a click, redirect, or form submit.
    if (hits.length) await window.__captureFindings(hits)
  }
  window.__captureScan = verify
  document.addEventListener('DOMContentLoaded', () => {
    for (const item of options.inject) {
      const target = document.querySelector(item.selector || 'body')
      if (target) {
        const span = document.createElement('span')
        span.textContent = item.text
        target[item.position || 'append'](span)
      }
    }
    maskInlineRuns()
    document.addEventListener('pointerdown', event => {
      const dot = document.createElement('div')
      dot.style.cssText = 'position:fixed;pointer-events:none;z-index:2147483647;width:18px;height:18px;border:3px solid #24bfc6;border-radius:100%;box-shadow:0 0 0 3px #17232b88;transform:translate(-50%,-50%)'
      dot.style.left = event.clientX + 'px'
      dot.style.top = event.clientY + 'px'
      document.documentElement.append(dot)
      setTimeout(() => dot.remove(), 350)
    }, true)
  }, { once: true })
}

export async function installRedaction(context, options = {}) {
  const counts = Object.create(null)
  const findings = []
  const rules = compileRules(options.patterns)
  const allowed = new Set([...rules.map(r => r.name), 'sensitive-field', 'selector'])
  await context.exposeBinding('__captureCounts', (_, batch) => {
    for (const [key, n] of Object.entries(batch)) {
      if (allowed.has(key) && Number.isSafeInteger(n) && n > 0) counts[key] = (counts[key] || 0) + n
    }
  })
  await context.exposeBinding('__captureFindings', (_, hits) => {
    for (const { pattern, length, selector } of hits) {
      if (allowed.has(pattern) && Number.isSafeInteger(length) && length > 0 &&
          typeof selector === 'string' && /^:root(?: (?:>|>>) \*:nth-child\(\d+\))*$/.test(selector)) {
        findings.push({ pattern, selector, length })
      }
    }
  })
  const opts = JSON.stringify({ selectors: options.selectors || [], inject: options.inject || [] })
  const serialized = rules.map(r => '{name:' + JSON.stringify(r.name) + ',expression:new RegExp(' +
    JSON.stringify(r.expression.source) + ',' + JSON.stringify(r.expression.flags) + ')}').join(',')
  await context.addInitScript({ content: '(' + install.toString() + ')(' + opts + ',[' + serialized + '],' + findMatches.toString() + ')' })
  return { counts, findings }
}

export async function scanPage(page) {
  for (const frame of page.frames()) {
    if (frame !== page.mainFrame() && new URL(frame.url(), page.url()).origin !== new URL(page.url()).origin) continue
    await frame.evaluate(() => window.__captureScan())
  }
}
