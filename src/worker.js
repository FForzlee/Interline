import { settings, condition, validate, videoPage } from './settings.js'
import { cacheId, fresh, epoch, clean } from './cache.js'
import { maxRetries, valid } from './protocol.js'
import { translate, sleep } from './api.js'
import { listModels } from './catalog.js'
import { savedKeys, credential, sealKeys, invalidateKeys } from './keys.js'
import { PageWindow } from './concurrency.js'

const { session, local } = chrome.storage
const ready = Promise.all(
  [local, session].map((area) => area.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' })),
)
const grants = (id) => 'doc:' + id
const jobs = new Set()
const cooldowns = new Map()
const windows = new Map()
const startActions = ['page', 'selection', 'selected', 'caption']
const message = (id, data, documentId) =>
  chrome.tabs.sendMessage(id, data, documentId ? { documentId } : { frameId: 0 })
async function secrets() {
  await ready
  return savedKeys()
}
const configured = (s, keys) => !!(s.service && s[s.service] && keys[s.service])
const configure = '请先在 Interline 设置中输入 API 密钥并选择服务和模型。'
chrome.runtime.onInstalled.addListener(async () => {
  await chrome.contextMenus.removeAll()
  chrome.contextMenus.create({
    id: 'page',
    title: 'Interline · 翻译此页',
    contexts: ['page', 'link', 'image'],
  })
  chrome.contextMenus.create({ id: 'selected', title: 'Interline · 翻译选区', contexts: ['selection'] })
})
chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.editable || info.frameId > 0) return
  const result = await command(tab.id, info.menuItemId).catch(() => ({ error: '此页面无法翻译。' }))
  if (result.error === configure) chrome.runtime.openOptionsPage()
  else if (result.error) {
    await chrome.action.setBadgeText({ tabId: tab.id, text: '!' })
    await chrome.action.setTitle({ tabId: tab.id, title: result.error })
  }
})
function revoke(id) {
  windows.delete(id)
  for (const job of jobs) if (job.id === id) job.abort()
  return session.remove(grants(id))
}
chrome.tabs.onRemoved.addListener(revoke)
chrome.tabs.onUpdated.addListener((id, change) => {
  if (change.status === 'loading') {
    chrome.action.setBadgeText({ tabId: id, text: '' }).catch(() => {})
    chrome.action.setTitle({ tabId: id, title: 'Interline' }).catch(() => {})
  }
})
async function reset() {
  const all = await session.get(null)
  await Promise.all(
    Object.entries(all)
      .filter(([k]) => k.startsWith('doc:'))
      .map(async ([k, v]) => {
        const id = Number(k.slice(4))
        await revoke(id)
        await message(id, { action: 'restore' }, v.doc).catch(() => {})
      }),
  )
}

async function command(id, action, options = {}) {
  if (!Number.isInteger(id) || id < 0) return { error: '找不到当前标签页。' }
  const s = await settings(),
    { keys } = await secrets()
  const tab = await chrome.tabs.get(id)
  const video = videoPage(tab.url)
  if (action === 'status') {
    const state = await message(id, { action }).catch(() => ({}))
    const pool = windows.get(id)
    if (state.status && pool) {
      state.concurrency = pool.limit
      state.adaptive = pool.adaptive
      state.running = pool.running
    }
    return {
      s,
      configured: configured(s, keys),
      video,
      state,
      restricted:
        !/^https?:/.test(tab.url || '') || tab.url.startsWith('https://chromewebstore.google.com/'),
    }
  }
  if (action === 'restore') await revoke(id)
  if (!startActions.includes(action)) {
    if (!['restore', 'pause', 'resume', 'cancel', 'mode', 'unselect', 'uncaption'].includes(action))
      return {}
    return message(id, { action, mode: options.mode }).catch(() => ({}))
  }
  if (!configured(s, keys)) return { error: configure }
  if (action === 'caption' && !video) return { error: '请打开 YouTube 视频播放页。' }
  if (!/^https?:/.test(tab.url || '')) return { error: '仅支持可访问的 HTTP 或 HTTPS 网页。' }
  try {
    const [target] = await chrome.scripting.executeScript({
      target: { tabId: id },
      files: ['content.js'],
    })
    const k = grants(id)
    let grant = (await session.get(k))[k]
    if (grant?.doc !== target.documentId) {
      await revoke(id)
      grant = { doc: target.documentId, token: crypto.randomUUID() }
    }
    if (action === 'page') {
      grant.window = { concurrency: s.concurrency, adaptive: s.adaptive }
      windows.set(id, new PageWindow(grant.window))
    }
    await session.set({ [k]: grant })
    await chrome.action.setBadgeText({ tabId: id, text: '' })
    await chrome.action.setTitle({ tabId: id, title: 'Interline' })
    const prefs = {
      scope: options.scope === 'article' || options.scope === 'full' ? options.scope : s.scope,
      mode: ['only', 'both'].includes(options.mode) ? options.mode : s.mode,
      concurrency: s.concurrency,
      adaptive: s.adaptive,
      style: s.style,
      caption: s.caption,
      context: s.context,
    }
    return await message(id, { action, prefs, token: grant.token }, grant.doc)
  } catch {
    return { error: 'Chrome 限制访问此页，或页面已切换。请在普通网页重新点击。' }
  }
}

async function handle(m) {
  await ready
  if (m.type === 'command') return command(m.id, m.action, m)
  if (m.type === 'clearCache') {
    await clean()
    return {}
  }
  const old = await settings(),
    { keys, unavailable } = await secrets()
  if (m.type === 'load') return { s: old, configured: Object.keys(keys), unavailable }
  if (m.type === 'listModels') return listModels(m.service, m.key || keys[m.service])
  if (m.type === 'clearKey' && ['OpenAI', 'Gemini'].includes(m.service)) {
    if (old.service === m.service) await reset()
    await local.remove(credential(m.service))
    invalidateKeys()
    return {}
  }
  if (m.type === 'save') {
    const s = validate(m.s)
    const changes = {}
    for (const name of ['Gemini', 'OpenAI']) {
      const key = m.keys?.[name]
      if (!key) continue
      if (typeof key !== 'string' || !/^[!-~]{4,512}$/.test(key)) return { error: '密钥格式有误。' }
      changes[name] = key
      keys[name] = key
    }
    if (!m.importing && s.service && !keys[s.service]) return { error: configure }
    if (Object.values(keys).some((k) => JSON.stringify([s.prompts, s.OpenAI, s.Gemini]).includes(k)))
      return { error: '请勿将密钥写入提示词。' }
    try {
      const encrypted = await sealKeys(changes)
      if (JSON.stringify(condition(old)) !== JSON.stringify(condition(s)) || changes[s.service])
        await reset()
      await local.set({ settings: s, ...encrypted })
      if (Object.keys(changes).length) invalidateKeys()
    } catch {
      return { error: '本地保存失败，请检查浏览器是否允许扩展存储数据。' }
    }
    if (old.days !== s.days) await clean(s.days)
    return {}
  }
}
chrome.runtime.onMessage.addListener((m, sender, reply) => {
  if (
    sender.id !== chrome.runtime.id ||
    !['popup.html', 'options.html'].some((page) => sender.url === chrome.runtime.getURL(page))
  )
    return
  if (m?.type === 'revealKey') {
    if (
      sender.url !== chrome.runtime.getURL('options.html') ||
      sender.frameId !== 0 ||
      !['OpenAI', 'Gemini'].includes(m.service)
    )
      return
    secrets().then(
      ({ keys }) => reply({ key: keys[m.service] ?? null }),
      () => reply({ key: null }),
    )
    return true
  }
  handle(m).then(reply, () => reply({ error: '操作失败，请检查配置或刷新页面。' }))
  return true
})
const maintain = () => settings().then((s) => clean(s.days))
chrome.runtime.onStartup.addListener(maintain)
chrome.runtime.onInstalled.addListener(maintain)

function checkBatch(items, context) {
  return (
    Array.isArray(items) &&
    items.length > 0 &&
    items.length <= 8 &&
    items.every(
      (x) =>
        x &&
        typeof x.id === 'string' &&
        /^i\d{1,12}$/.test(x.id) &&
        typeof x.text === 'string' &&
        x.text.length > 0 &&
        x.text.length <= 24000 &&
        (!Object.hasOwn(x, 'reference') ||
          (context && typeof x.reference === 'string' && x.reference.length <= 320)),
    ) &&
    new Set(items.map((x) => x.id)).size === items.length
  )
}
async function batch(job, port, m) {
  const { signal, id } = job
  const k = grants(id)
  const [s, sessionData, { keys }] = await Promise.all([settings(), session.get(k), secrets()])
  const grant = sessionData[k]
  const context = m.kind === 'page' && s.context
  let attempt = m.attempt ?? 0
  if (
    !grant ||
    grant.doc !== port.sender.documentId ||
    grant.token !== m.token ||
    !configured(s, keys) ||
    !['page', 'selection', 'caption'].includes(m.kind) ||
    !checkBatch(m.items, context) ||
    !Number.isInteger(attempt) ||
    attempt < 0 ||
    attempt > maxRetries ||
    ((m.kind !== 'page' || attempt > 0) && m.items.length !== 1)
  )
    throw Error()
  const items = m.items.map(({ id, text, reference }) => ({
    id,
    text,
    ...(reference ? { reference } : {}),
  }))
  const stamp = epoch(),
    ids = new Map()
  if (s.days) await Promise.all(items.map(async (x) => ids.set(x.id, await cacheId(s, x))))
  const hits = s.days ? await local.get([...ids.values()]) : {}
  const missing = [],
    save = {}
  signal.throwIfAborted()
  for (const item of items) {
    const hit = hits[ids.get(item.id)]
    if (fresh(hit, s.days) && valid(item.text, hit.value))
      port.postMessage({ id: item.id, text: hit.value })
    else missing.push(item)
  }
  if (!missing.length) return {}
  if (m.kind === 'page') {
    if (!windows.has(id)) windows.set(id, new PageWindow(grant.window ?? s))
    job.pool = windows.get(id)
  }
  const run = () =>
    translate(
      s,
      keys[s.service],
      missing,
      (id, text, partial) => {
        signal.throwIfAborted()
        if (Object.values(keys).some((k) => text.includes(k))) {
          if (!partial) throw Error()
          return
        }
        port.postMessage({ id, text, partial })
        if (!partial && s.days) save[ids.get(id)] = { time: Date.now(), value: text }
      },
      signal,
      async () => {
        for (;;) {
          await job.ready()
          signal.throwIfAborted()
          const remaining = (cooldowns.get(s.service) || 0) - Date.now()
          if (remaining > 120000) throw Error('cooldown')
          if (remaining > 0) await sleep(remaining, signal)
          else if (!job.pool) return
          else if (job.pool.running < job.pool.limit) return job.pool.enter()
          else await job.pool.wait(signal)
        }
      },
      sleep,
      (ms) => cooldowns.set(s.service, Math.max(cooldowns.get(s.service) || 0, Date.now() + ms)),
      attempt,
    )
  let result = await run()
  // Page retries share the page scheduler. Selections and captions have just one live item.
  if (m.kind !== 'page') {
    const id = missing[0].id
    while (result.issues?.[id] && result.attempt < maxRetries) {
      signal.throwIfAborted()
      attempt = result.attempt + 1
      result = await run()
    }
    if (result.issues?.[id]) return { error: result.issues[id] + '，已保留原文。' }
  }
  if (
    !result.error &&
    !result.interrupted &&
    !signal.aborted &&
    stamp === epoch() &&
    Object.keys(save).length
  ) {
    try {
      await local.set(save)
    } catch {
      await clean(s.days)
    }
  }
  return result
}
chrome.runtime.onConnect.addListener((port) => {
  const sender = port.sender
  if (
    port.name !== 'interline' ||
    sender?.id !== chrome.runtime.id ||
    sender.frameId !== 0 ||
    !sender.tab ||
    !sender.documentId
  ) {
    port.disconnect()
    return
  }
  const controller = new AbortController()
  let resume,
    gate,
    started = false
  const job = {
    id: sender.tab.id,
    signal: controller.signal,
    abort() {
      controller.abort()
      resume?.()
    },
    ready: () => gate,
  }
  jobs.add(job)
  port.onDisconnect.addListener(() => {
    job.abort()
    jobs.delete(job)
  })
  port.onMessage.addListener((m) => {
    if (m?.control === 'pause' && !gate) {
      gate = new Promise((resolve) => (resume = resolve))
      return
    }
    if (m?.control === 'resume') {
      resume?.()
      gate = null
      return
    }
    if (started) return
    started = true
    batch(job, port, m)
      .catch(() => ({ error: '任务中断，请重新启动。' }))
      .then((result) => {
        jobs.delete(job)
        if (!job.signal.aborted) port.postMessage({ done: true, ...result, limit: job.pool?.limit })
        else port.disconnect()
      })
  })
})
