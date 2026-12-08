import http from 'node:http'
import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'

export function demoServer() {
  return http.createServer(async (request, response) => {
    const pathname = new URL(request.url, 'http://localhost').pathname
    const found = pathname === '/' || pathname === '/index.html'
    const asset = found ? 'index.html' : pathname === '/style.css' ? 'style.css' : '404.html'
    try {
      const body = await readFile(new URL(asset, import.meta.url))
      response.writeHead(asset === '404.html' ? 404 : 200, {
        'Content-Type': asset === 'style.css' ? 'text/css' : 'text/html; charset=utf-8',
        'Cache-Control': 'no-store'
      })
      response.end(body)
    } catch { response.writeHead(500).end() }
  })
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  demoServer().listen(Number(process.env.PORT || 4321), '127.0.0.1')
}
