import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { PublicError } from './config.mjs'

const execute = promisify(execFile)
async function media(tool, args) {
  try { return (await execute(tool, args, { maxBuffer: 2 ** 20 })).stdout }
  catch { throw new PublicError(tool + ' failed. Check the media tools with capture check and ensure the output disk has room.') }
}
const ff = args => media('ffmpeg', ['-nostdin', '-hide_banner', '-loglevel', 'error', '-filter_complex_threads', '1', '-y', ...args])
const encode = ['-an', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p', '-chroma_sample_location', 'left', '-r', '30', '-movflags', '+faststart']
export async function duration(file) {
  const value = Number(await media('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file]))
  if (!(value > 0)) throw new PublicError('The recorded video has no duration.')
  return value
}
export const even = n => n - n % 2

export async function encodeScenario({ raw, stamp, captions, viewport, trimStart, output }) {
  const seconds = await duration(raw)
  const trim = Math.min(trimStart, Math.max(0, seconds - 0.2))
  const args = ['-ss', String(trim), '-i', raw, '-i', stamp]
  const filters = [
    '[0:v]fps=30,scale=' + even(viewport.width) + ':' + even(viewport.height) + ',setsar=1[v0]',
    '[v0][1:v]overlay=8:8[v1]'
  ]
  let n = 1
  for (const caption of captions) {
    const start = Math.max(0, caption.start - trim)
    const end = Math.min(caption.end ?? seconds, seconds) - trim
    if (end <= start) continue
    args.push('-i', caption.file)
    const source = '[v' + n + '][' + (n + 1) + ':v]'
    const enable = "enable='between(t," + start.toFixed(3) + ',' + end.toFixed(3) + ")'"
    filters.push(source + 'overlay=(W-w)/2:H-h-8:' + enable + '[v' + (++n) + ']')
  }
  await ff([...args, '-filter_complex', filters.join(';'), '-map', '[v' + n + ']', ...encode, output])
  return duration(output)
}

export async function titleClip(png, file) {
  await ff(['-loop', '1', '-framerate', '30', '-i', png, '-t', '1', '-vf', 'setsar=1', ...encode, file])
}

export async function assemble(clips, tmp, out, scenarios) {
  const manifest = path.join(tmp, 'clips.txt')
  // The paths are internally generated and relative to this manifest, even if the
  // user chose a working directory containing quotes or other special characters.
  await writeFile(manifest, clips.map(name => "file '" + name + "'").join('\n'))
  const reel = path.join(out, 'demo.mp4')
  await ff(['-f', 'concat', '-safe', '1', '-i', manifest, '-c', 'copy', '-movflags', '+faststart', reel])
  const palette = path.join(tmp, 'palette.png')
  const gif = path.join(out, 'demo.gif')
  for (const [width, fps] of [[960, 12], [720, 10], [540, 8], [400, 6], [320, 4], [200, 2], [120, 1]]) {
    const scale = 'fps=' + fps + ',scale=' + width + ':-1:flags=lanczos'
    await ff(['-i', reel, '-vf', scale + ',palettegen=stats_mode=diff', '-frames:v', '1', '-update', '1', palette])
    await ff(['-i', reel, '-i', palette, '-filter_complex', scale + '[scaled];[scaled][1:v]paletteuse=dither=bayer:diff_mode=rectangle', '-loop', '0', gif])
    if ((await stat(gif)).size <= 8_000_000) break
    if (fps === 1) throw new PublicError('GIF exceeds 8 MB at minimum resolution. Shorten the scenarios.')
  }
  const first = scenarios[0].duration
  const last = scenarios.at(-1).duration
  const total = await duration(reel)
  const times = [0.4, 1 + first * (scenarios.length === 1 ? 0.25 : 0.5), total - last + last * (scenarios.length === 1 ? 0.75 : 0.2)]
  for (const [i, t] of times.entries()) {
    await ff(['-ss', t.toFixed(3), '-i', reel, '-frames:v', '1', '-update', '1', path.join(out, 'stills', (i + 1) + '.png')])
  }
}
