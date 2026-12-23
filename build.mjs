import { build } from 'esbuild'
import { mkdir, readFile, writeFile, readdir } from 'node:fs/promises'
import { zipSync, zlibSync } from 'fflate'

// Rounded ink tile with alternating lines of source and translation.
function icon(n) {
  const word = (x) => {
    const b = Buffer.alloc(4)
    b.writeUInt32BE(x >>> 0)
    return b
  }
  const chunk = (type, data) => {
    const bytes = Buffer.concat([Buffer.from(type), data])
    let c = -1
    for (const v of bytes) {
      c ^= v
      for (let i = 0; i < 8; i++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0)
    }
    return Buffer.concat([word(data.length), bytes, word(~c)])
  }
  const raw = []
  for (let y = 0; y < n; y++) {
    raw.push(0)
    for (let x = 0; x < n; x++) {
      const a = ((x + 0.5) * 16) / n,
        b = ((y + 0.5) * 16) / n
      const inside = Math.hypot(Math.max(0, Math.abs(a - 8) - 4), Math.max(0, Math.abs(b - 8) - 4)) <= 4
      const line = (i, w) => Math.hypot(Math.max(0, 4 - a, a - w), b - i) < 1
      raw.push(
        ...(line(4, 12) || line(10, 11)
          ? [255, 255, 255]
          : line(7, 9) || line(13, 8)
            ? [120, 234, 195]
            : [16, 85, 75]),
        inside ? 255 : 0,
      )
    }
  }
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', Buffer.concat([word(n), word(n), Buffer.from([8, 6, 0, 0, 0])])),
    chunk('IDAT', zlibSync(Uint8Array.from(raw))),
    chunk('IEND', Buffer.alloc(0)),
  ])
}
const files = {}
for (const name of ['popup.html', 'options.html', 'ui.css', 'manifest.json'])
  files[name] = await readFile('src/' + name)
for (const size of [16, 32, 48, 128]) files[size + '.png'] = icon(size)
for (const name of ['worker', 'content', 'popup', 'options']) {
  const result = await build({
    entryPoints: ['src/' + name + '.js'],
    bundle: true,
    write: false,
    target: 'chrome120',
    format: 'iife',
  })
  files[name + '.js'] = result.outputFiles[0].contents
}
await mkdir('Interline', { recursive: true })
for (const name of await readdir('Interline'))
  if (!Object.hasOwn(files, name)) throw Error('扩展目录含未知文件 ' + name)
for (const [name, bytes] of Object.entries(files)) await writeFile('Interline/' + name, bytes)
await writeFile('Interline.zip', zipSync(files))
console.log('Interline/ + Interline.zip', Object.keys(files).length, 'files')
