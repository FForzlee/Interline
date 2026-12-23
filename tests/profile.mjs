import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import path from 'node:path'

// Long Windows sandbox temp paths can exceed the limit for Chrome's IndexedDB files.
const root = path.resolve('test-results')
await mkdir(root, { recursive: true })
if (process.platform === 'win32') {
  process.env.TEMP = root
  process.env.TMP = root
}

export async function withProfile(run) {
  const profile = await mkdtemp(path.join(root, 'chrome-'))
  try {
    await run(profile)
  } finally {
    if (path.dirname(profile) !== root || !path.basename(profile).startsWith('chrome-'))
      throw Error('Invalid test path')
    await rm(profile, { recursive: true, force: true, maxRetries: 4 })
  }
}
