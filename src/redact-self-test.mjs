import http from 'node:http'
import { once } from 'node:events'
import { launch } from './record.mjs'
import { installRedaction, scanPage } from './redact.mjs'
import { PublicError } from './config.mjs'

// Synthetic inputs for the self-test only.
export async function redactTest() {
  const fake = 'sk-' + 'fake-test-only-123456789'
  const html = '<p id="copy">' + fake + '</p><input id="field"><div id="host"></div>' +
    '<script>field.value=copy.textContent;host.attachShadow({mode:"open"}).innerHTML="<p>"+copy.textContent+"</p>"</script>'
  const server = http.createServer((_, res) => res.writeHead(200, { 'Content-Type': 'text/html' }).end(html))
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  let browser
  try {
    browser = await launch()
    const context = await browser.newContext()
    const { counts, findings } = await installRedaction(context)
    const page = await context.newPage()
    await page.goto('http://127.0.0.1:' + server.address().port)
    await scanPage(page)
    const hidden = await page.evaluate(() => {
      const copy = document.querySelector('#copy [data-capture-redacted]')
      const field = document.querySelector('#field')
      const shadow = document.querySelector('#host').shadowRoot.querySelector('[data-capture-redacted]')
      return [copy, field, shadow].every(el => {
        if (!el?.hasAttribute('data-capture-redacted')) return false
        const css = getComputedStyle(el)
        return css.opacity === '1' && css.filter.includes('blur(8px)') && css.borderRadius === '3px' &&
          css.color === 'rgba(0, 0, 0, 0)' && css.webkitTextFillColor === css.color &&
          css.caretColor === css.color && css.textShadow === 'none'
      })
    })
    if (!hidden || findings.length || !(counts.openai >= 3)) throw new PublicError('Redaction self-test failed.')
  } finally {
    await browser?.close()
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
  }
}
