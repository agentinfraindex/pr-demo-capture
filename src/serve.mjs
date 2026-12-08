import { execFile, spawn } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { PublicError } from './config.mjs'

// A POSIX process group includes the shell and the development server it starts.
export function startServer(command, cwd) {
  if (!command) return { wait: async () => {}, stop: async () => {} }
  const grouped = process.platform !== 'win32'
  const proc = spawn(command, { shell: true, cwd, detached: grouped, stdio: 'ignore' })
  let ended = false
  proc.once('error', () => { ended = true })
  proc.once('exit', () => { ended = true })
  return {
    async wait(url, signal) {
      const until = Date.now() + 30000
      while (Date.now() < until) {
        signal?.throwIfAborted()
        if (ended) throw new PublicError('The serve command exited before the app was ready.')
        try {
          const response = await fetch(url, { signal: AbortSignal.timeout(1000), redirect: 'manual' })
          await response.body?.cancel()
          if (response.status < 400) return
        } catch {}
        await delay(150)
      }
      throw new PublicError('Server readiness timed out after 30 seconds.')
    },
    async stop() {
      if (!proc.pid) return
      if (!grouped) {
        await new Promise(resolve => execFile('taskkill', ['/pid', String(proc.pid), '/T', '/F'], resolve))
        return
      }
      function kill(sig) {
        try { process.kill(-proc.pid, sig) } catch {}
      }
      kill('SIGTERM')
      await delay(200)
      kill('SIGKILL')
    }
  }
}
