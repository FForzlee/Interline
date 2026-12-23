import './profile.mjs'
import { chromium } from 'playwright-core'
import assert from 'node:assert/strict'
import path from 'node:path'
import { defaults } from '../src/settings.js'
const c = await chromium.launchPersistentContext('', {
  channel: 'chrome',
  headless: true,
  args: ['--enable-unsafe-extension-debugging', '--host-resolver-rules=MAP * ~NOTFOUND'],
  ignoreDefaultArgs: ['--disable-extensions'],
})
const count = 97,
  delay = 180
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
try {
  const cdp = await c.browser().newBrowserCDPSession()
  const sw = c.waitForEvent('serviceworker')
  const { id } = await cdp.send('Extensions.loadUnpacked', { path: path.resolve('Interline') })
  const worker = await sw
  const version = await worker.evaluate(
    async ({ s, delay }) => {
      await chrome.storage.local.set({ settings: s })

      globalThis.stats = { running: 0, peak: 0, requests: [], aborted: 0 }
      globalThis.fetch = async (url, { body, signal }) => {
        const items = JSON.parse(JSON.parse(body).input)
        stats.requests.push(items.map((x) => Number(x.text.split(' ').at(-1))))
        if (stats.burst) {
          const n = stats.requests.length
          if (n <= 8) {
            await new Promise((resolve) => setTimeout(resolve, 80))
            stats.lastLimit = Date.now()
            return new Response('{}', { status: 429, headers: { 'Retry-After': '1' } })
          }
          stats.firstRetry ??= Date.now()
          if (n <= 12) stats.afterLimit = Math.max(stats.afterLimit, stats.running + 1)
        }
        if (stats.rateLimit && stats.requests.length === 1)
          return new Response('{}', { status: 429, headers: { 'Retry-After': '1' } })
        stats.peak = Math.max(stats.peak, ++stats.running)
        try {
          await new Promise((resolve, reject) => {
            const cancel = () => {
              stats.aborted++
              clearTimeout(t)
              reject(signal.reason)
            }
            const t = setTimeout(() => {
              signal.removeEventListener('abort', cancel)
              resolve()
            }, delay)
            signal.addEventListener('abort', cancel, { once: true })
          })
          const delta =
            items
              .flatMap((x) => {
                const n = Number(x.text.split(' ').at(-1))
                const limit = stats.drop?.[n]
                if (limit && stats.requests.filter((ids) => ids.includes(n)).length <= limit) return []
                return [JSON.stringify({ id: x.id, text: '译' + x.text })]
              })
              .join('\n') + '\n'
          return new Response(
            'data: ' +
              JSON.stringify({ type: 'response.output_text.delta', delta }) +
              '\n\ndata: {"type":"response.completed"}\n\n',
          )
        } finally {
          stats.running--
        }
      }
      return chrome.runtime.getManifest().version
    },
    { s: { ...defaults, days: 0, OpenAI: 'gpt-5.4-mini', service: 'OpenAI', scope: 'article' }, delay },
  )
  const tab = c.pages()[0]
  await tab.route('**/*', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body:
        '<!doctype html><style>*{margin:0}p{height:120px}</style><article>' +
        Array.from({ length: count }, (_, i) => '<p id="b' + i + '">Line number ' + i + '</p>').join(
          '',
        ) +
        '</article>',
    }),
  )
  await tab.goto('https://fixture.test/article')
  const ui = await c.newPage()
  await ui.goto('chrome-extension://' + id + '/options.html')
  await ui.waitForSelector('#OpenAI option[value="gpt-5.4-mini"]', { state: 'attached' })
  await ui.fill('#OpenAIKey', 'local-only-fixture')
  await ui.selectOption('#service', 'OpenAI')
  await ui.click('#save')
  await ui.getByText('设置已保存').waitFor()
  await tab.bringToFront()
  const { targetId } = (
    await cdp.send('Target.getTargets', { filter: [{ type: 'tab' }] })
  ).targetInfos.find((t) => t.url === tab.url())
  await cdp.send('Extensions.triggerAction', { id, targetId })
  const tabId = await worker.evaluate(
    async () =>
      (await chrome.tabs.query({ active: true })).find((t) => t.url?.startsWith('https://fixture.test'))
        .id,
  )
  const command = (action) =>
    ui.evaluate(({ id, action }) => chrome.runtime.sendMessage({ type: 'command', action, id }), {
      id: tabId,
      action,
    })
  const stats = () => worker.evaluate(() => stats)
  const start = async () => {
    await tab.evaluate(() => {
      document.getElementById('b64').scrollIntoView()
      const t0 = performance.now()
      window.timing = {}
      const observer = new MutationObserver(() => {
        const t = Math.round(performance.now() - t0)
        if (document.querySelector('#b64 > [data-interline]')) timing.visible ??= t
        if ([...document.querySelectorAll('p')].every((p) => p.querySelector('[data-interline]'))) {
          timing.total = t
          observer.disconnect()
        }
      })
      observer.observe(document.body, { subtree: true, childList: true })
    })
    await command('page')
  }
  await start()
  await tab.waitForFunction(() => timing.total, null, { timeout: 10000 })
  const first = await stats(),
    times = await tab.evaluate(() => timing)
  console.log({
    version,
    count,
    delay,
    ...times,
    requests: first.requests.length,
    peak: first.peak,
    firstWave: first.requests.slice(0, first.peak),
  })
  assert.equal(new Set(first.requests.flat()).size, count)
  assert.equal(first.requests.flat().length, count)
  if (version !== '1.1.0') {
    assert.equal(first.peak, defaults.concurrency)
    const screen = first.requests.slice(0, 8).filter((batch) => batch.some((n) => n >= 64 && n <= 69))
    assert.deepEqual(screen.flat().sort(), [64, 65, 66, 67, 68, 69])
    assert.ok(screen.every((batch) => batch.length <= 3))
    assert.ok(first.requests.slice(0, first.peak).flat().includes(64))
    assert.ok(times.visible < times.total)
    // Wait for outstanding batches to finish before testing controls on a fresh task.
    await command('restore')
    await worker.evaluate(() => {
      stats.requests = []
      stats.aborted = 0
    })
    await start()
    await sleep(65)
    await command('pause')
    const active = (await stats()).requests.length
    await sleep(delay + 80)
    assert.equal((await stats()).requests.length, active)
    await tab.evaluate(() => document.getElementById('b4').scrollIntoView())
    await command('resume')
    await sleep(80)
    const resumed = await stats()
    assert.ok(resumed.requests.slice(active).flat().includes(4))
    await command('cancel')
    await sleep(delay + 50)
    const stopped = await stats()
    assert.equal(stopped.requests.length, resumed.requests.length)
    assert.equal(stopped.aborted, resumed.running)
    assert.ok(stopped.aborted > 1)
    assert.equal((await command('status')).state.status, '已取消')
    console.log('PASS scroll priority, pause/resume and concurrent abort')
    await command('restore')
    await worker.evaluate(() => {
      stats.requests = []
    })
    await start()
    await sleep(45)
    await tab.evaluate(() => document.getElementById('b5').scrollIntoView())
    await sleep(delay + 40)
    const scrolled = await stats()
    assert.ok(
      scrolled.requests
        .slice(defaults.concurrency, defaults.concurrency * 2)
        .flat()
        .includes(5),
    )
    console.log('PASS new viewport receives next available slot without pausing')
    await command('restore')
    const waitStatus = async (status) => {
      for (let i = 0; i < 100; i++) {
        const { state } = await command('status')
        if (state.status === status) return state
        await sleep(50)
      }
      assert.fail('Timed out waiting for ' + status)
    }
    await worker.evaluate(async () => {
      stats.requests = []
      stats.drop = { 65: 1, 66: 2, 67: 3 }
      const { settings } = await chrome.storage.local.get('settings')
      await chrome.storage.local.set({ settings: { ...settings, days: 7 } })
    })
    await start()
    const partial = await waitStatus('部分未完成')
    const recovered = await stats()
    assert.equal(recovered.peak, defaults.concurrency)
    assert.equal(partial.done, count - 1)
    assert.match(partial.error, /未返回 1 段/)
    assert.equal(await tab.locator('#b67').innerText(), 'Line number 67')
    assert.equal(new Set(recovered.requests.slice(0, first.requests.length).flat()).size, count)
    const repairs = recovered.requests.slice(first.requests.length)
    assert.ok(repairs.every((batch) => batch.length === 1))
    assert.deepEqual(repairs.flat().sort(), [65, 66, 66, 67, 67])
    console.log('PASS 97 paragraphs, 3 omissions, 5 isolated retries, 96 completed, 1 original')
    await command('restore')
    await worker.evaluate(() => {
      stats.requests = []
      stats.drop = null
    })
    await start()
    const complete = await waitStatus('等待新内容')
    assert.equal(complete.done, count)
    assert.equal(complete.error, '')
    assert.deepEqual((await stats()).requests, [[67]])
    console.log('PASS successful siblings and repairs cached without caching failed item')
    await command('restore')
    await worker.evaluate(async () => {
      const { settings } = await chrome.storage.local.get('settings')
      await chrome.storage.local.set({ settings: { ...settings, days: 0 } })
      stats.requests = []
      stats.drop = { 64: 3 }
    })
    await start()
    await sleep(70)
    await command('pause')
    await sleep(delay + 60)
    assert.equal((await stats()).requests.flat().filter((x) => x === 64).length, 1)
    await command('resume')
    for (let i = 0; i < 80; i++) {
      if ((await stats()).requests.flat().filter((x) => x === 64).length === 2) break
      await sleep(20)
    }
    assert.match((await command('status')).state.status, /补译/)
    await command('cancel')
    await sleep(delay + 60)
    assert.equal((await stats()).requests.flat().filter((x) => x === 64).length, 2)
    assert.equal((await command('status')).state.status, '已取消')
    console.log('PASS paused repair waits for resume, cancellation stops further retries')
    await command('restore')
    await worker.evaluate(() => {
      stats.requests = []
      stats.drop = null
      stats.burst = true
      stats.afterLimit = 0
    })
    await start()
    await sleep(440)
    const reduced = (await command('status')).state
    assert.equal(reduced.concurrency, 4)
    assert.equal(reduced.adaptive, true)
    assert.equal((await stats()).requests.length, 8)
    const recoveredLimit = await waitStatus('等待新内容')
    const limited = await stats()
    assert.ok(limited.firstRetry - limited.lastLimit >= 985)
    assert.equal(limited.afterLimit, 4)
    assert.equal(recoveredLimit.done, count)
    assert.ok(recoveredLimit.concurrency > 4)
    console.log(
      'PASS burst of 8 HTTP 429s, reduced to 4, respected Retry-After, recovered to',
      recoveredLimit.concurrency,
    )
    await command('restore')
    await worker.evaluate(async () => {
      stats.requests = []
      stats.drop = null
      stats.burst = false
      stats.rateLimit = true
      const { settings } = await chrome.storage.local.get('settings')
      settings.concurrency = 2
      settings.adaptive = false
      await chrome.storage.local.set({ settings })
    })
    await start()
    await sleep(500)
    assert.ok((await stats()).requests.length <= 2)
    await sleep(740)
    assert.ok((await stats()).requests.length > 2)
    assert.equal((await command('status')).state.concurrency, 2)
    await command('restore')
    console.log('PASS shared Retry-After and custom concurrency')
    await sleep(100)
    await tab.evaluate(() => {
      document.querySelector('article').innerHTML = Array.from(
        { length: 1201 },
        (_, i) => '<p id="b' + i + '">Line number ' + i + '</p>',
      ).join('')
      document.getElementById('b64').scrollIntoView()
    })
    await worker.evaluate(async () => {
      stats.requests = []
      stats.rateLimit = false
      stats.peak = 0
      const { settings } = await chrome.storage.local.get('settings')
      await chrome.storage.local.set({ settings: { ...settings, concurrency: 8, adaptive: true } })
    })
    await command('page')
    const long = await waitStatus('等待新内容')
    const ramp = await stats()
    assert.equal(long.done, 1201)
    assert.equal(ramp.peak, 32)
    assert.equal(long.concurrency, 32)
    assert.equal(new Set(ramp.requests.flat()).size, 1201)
    assert.equal(ramp.requests.flat().length, 1201)
    console.log('PASS automatic growth from 8 to 32 with 1201 unique paragraphs')
    await command('restore')
    await tab.evaluate(() => {
      const article = document.querySelector('article')
      const list = document.createElement('div')
      list.style.cssText = 'height:240px;overflow:auto'
      list.append(...Array.from(article.children).slice(0, -1))
      article.prepend(list)
      window.scrollTo(0, 0)
      list.scrollTop = 600
    })
    await worker.evaluate(async () => {
      stats.peak = 0
      stats.requests = []
      const { settings } = await chrome.storage.local.get('settings')
      await chrome.storage.local.set({ settings: { ...settings, concurrency: 32, adaptive: false } })
    })
    await command('page')
    const fixed = await waitStatus('等待新内容')
    const nested = await stats()
    assert.equal(fixed.adaptive, false)
    assert.equal(nested.peak, 32)
    assert.equal(fixed.done, 1201)
    assert.ok(nested.requests.slice(0, 32).some((ids) => ids.length === 1 && ids[0] === 5))
    assert.ok(
      nested.requests.slice(0, 32).some((ids) => ids.length === 2 && ids[0] === 6 && ids[1] === 1200),
    )
    console.log('PASS fixed 32 and viewport clipping for a nested scroll panel')
    await command('restore')
  }
} finally {
  await c.close()
}
