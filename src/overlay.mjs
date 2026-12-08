import { even } from './ffmpeg.mjs'

// Use a separate, unrecorded page. All user strings are assigned as text.
export async function renderer(browser, viewport) {
  const width = even(viewport.width)
  const height = even(viewport.height)
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 })
  await page.setContent(`<style>
    * { box-sizing:border-box } body { margin:0; color:white; font:600 18px system-ui,sans-serif }
    main { display:inline-flex; align-items:center; gap:9px; width:max-content; max-width:calc(100vw - 16px);
      padding:7px 11px; border-radius:7px; background:rgba(16,23,32,.88); overflow:hidden }
    .stamp { font:600 clamp(10px,1.5vw,17px) monospace } .stamp span { overflow:hidden; text-overflow:ellipsis; white-space:nowrap }
    b { border-radius:3px; padding:3px 5px; background:#26796c; font:700 .8em system-ui }
    b.error { background:#a84238 } .caption { display:block; text-align:center; white-space:pre-wrap;
      overflow-wrap:anywhere; max-height:40vh; font-size:clamp(12px,2.5vw,26px) }
    .title { width:100vw; max-width:none; height:100vh; padding:7vw; border-radius:0; flex-direction:column;
      align-items:flex-start; justify-content:center; background:#14232c; gap:2vh }
    .title strong { font:650 clamp(20px,5vw,68px) system-ui; overflow-wrap:anywhere; max-width:100% }
    .title small { font:500 clamp(10px,2vw,24px) monospace; color:#a2e0d9; overflow-wrap:anywhere }
    </style><main></main>`)
  return {
    async png(type, lines, file) {
      await page.evaluate(({ type, lines }) => {
        const main = document.querySelector('main')
        main.className = type
        main.replaceChildren()
        const tags = type === 'stamp' ? ['b', 'span'] : type === 'title' ? ['strong', 'small', 'small'] : ['span']
        for (const [i, line] of lines.entries()) {
          const el = document.createElement(tags[i])
          el.textContent = line
          if (line === 'ERROR') el.className = 'error'
          main.append(el)
        }
      }, { type, lines })
      await page.locator('main').screenshot({ path: file, omitBackground: true })
    },
    close: () => page.close()
  }
}
