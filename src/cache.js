import { condition } from './settings.js'
const prefix = 'translation:'
export async function cacheId(s, item) {
  const bytes = new TextEncoder().encode(JSON.stringify([1, ...condition(s), item.text, item.reference]))
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  return prefix + Array.from(hash, (b) => b.toString(16).padStart(2, '0')).join('')
}
export const fresh = (entry, days) => days > 0 && entry?.time > Date.now() - days * 86400000
let revision = 0
export const epoch = () => revision
export async function clean(days = 0) {
  revision++
  const all = await chrome.storage.local.get(null)
  const keys = Object.keys(all).filter((k) => k.startsWith(prefix))
  const kept = keys.filter((k) => fresh(all[k], days)).sort((a, b) => all[b].time - all[a].time)
  let size = 0
  const keep = new Set(
    kept.filter((k) => (size += k.length * 2 + all[k].value.length * 3 + 100) < 6500000),
  )
  await chrome.storage.local.remove(keys.filter((k) => !keep.has(k)))
}
