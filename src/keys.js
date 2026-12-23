// Only the extension worker imports this module. The API keys are separate from
// exportable settings. Anyone controlling the entire profile can still use them.
const providers = ['OpenAI', 'Gemini']
export const credential = (name) => 'credential:' + name
const utf8 = new TextEncoder()
const algorithm = (name, iv) => ({ name: 'AES-GCM', iv, additionalData: utf8.encode(credential(name)) })
const encode = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes)))
const decode = (value) => Uint8Array.from(atob(value), (c) => c.charCodeAt(0))

// IndexedDB can persist a non-extractable CryptoKey through structured cloning.
// A read-write transaction serializes simultaneous first saves.
async function profileKey(create) {
  const candidate = create
    ? await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
    : null
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('interline-credentials', 1)
    request.onupgradeneeded = () => request.result.createObjectStore('keys')
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const db = request.result
      const tx = db.transaction('keys', create ? 'readwrite' : 'readonly')
      const store = tx.objectStore('keys')
      const read = store.get('profile')
      read.onsuccess = () => {
        if (!read.result && candidate) store.add(candidate, 'profile')
      }
      tx.oncomplete = () => resolve(read.result ?? candidate)
      tx.onabort = () => reject(tx.error)
      db.close()
    }
  })
}

export async function sealKeys(changes) {
  const output = {}
  if (!Object.keys(changes).length) return output
  const key = await profileKey(true)
  for (const [name, value] of Object.entries(changes)) {
    const iv = crypto.getRandomValues(new Uint8Array(12))
    const data = await crypto.subtle.encrypt(algorithm(name, iv), key, utf8.encode(value))
    output[credential(name)] = { iv: encode(iv), data: encode(data) }
  }
  return output
}

async function readKeys() {
  const records = await chrome.storage.local.get(providers.map(credential))
  const keys = {},
    unavailable = []
  if (Object.keys(records).length) {
    const key = await profileKey(false).catch(() => null)
    for (const name of providers) {
      const entry = records[credential(name)]
      if (entry === undefined) continue
      try {
        const data = await crypto.subtle.decrypt(
          algorithm(name, decode(entry.iv)),
          key,
          decode(entry.data),
        )
        keys[name] = new TextDecoder().decode(data)
      } catch {
        unavailable.push(name)
      }
    }
  }
  return { keys, unavailable }
}

// Share the cold read across concurrent batches. No plaintext copy in persistent storage.
let current
export function invalidateKeys() {
  current = undefined
}
chrome.storage.local.onChanged.addListener((changes) => {
  if (providers.some((name) => changes[credential(name)])) invalidateKeys()
})
export async function savedKeys() {
  current ??= readKeys().catch((error) => {
    invalidateKeys()
    throw error
  })
  const { keys, unavailable } = await current
  return { keys: { ...keys }, unavailable }
}
