import './profile.mjs'
import { chromium } from 'playwright-core'
import path from 'node:path'
import { mkdir, writeFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const c = await chromium.launchPersistentContext('', {
  channel: 'chrome',
  headless: true,
  args: ['--enable-unsafe-extension-debugging', '--host-resolver-rules=MAP * ~NOTFOUND'],
  ignoreDefaultArgs: ['--disable-extensions'],
})
const errors = []
c.setDefaultTimeout(4500)
c.on('weberror', (e) => errors.push(e.error().message))
const out = 'test-results/'
await mkdir(out, { recursive: true })
const fixture =
  '<!doctype html><meta charset=utf-8><title>Original title</title><nav>Menu</nav><article><h1>Hello</h1><p id="mix">Visit <a href="#here">Ian</a> and <em>Jiwoo</em> with <code>npm test</code> plus $x^2$.</p><button id="clicks" onclick="window.count=(window.count||0)+1">Click me</button><table><tr><td>Cell</td></tr></table><p>Repeat</p><p>Repeat</p><p id="changing">Old comment</p><p id="evil">Unsafe</p><textarea>never submit</textarea></article><footer>About</footer>'
const yt =
  '<div id="movie_player" class="html5-video-player"><video></video><div class="caption-window"><span class="ytp-caption-segment">Manual cue</span></div></div>'
await c.route('**/*', (route) => {
  const u = new URL(route.request().url())
  if (u.protocol === 'chrome-extension:') return route.continue()
  if (!['local.test', 'www.youtube.com'].includes(u.hostname)) return route.abort()
  return route.fulfill({
    contentType: 'text/html',
    body: u.hostname === 'www.youtube.com' ? yt : u.pathname === '/empty' ? '<div>Empty</div>' : fixture,
  })
})
const browser = c.browser(),
  cdp = await browser.newBrowserCDPSession()
const targets = async (filter) => (await cdp.send('Target.getTargets', { filter })).targetInfos
let worker, id, options, tab, other, popup
async function toolbar(page) {
  await page.bringToFront()
  const target = (await targets([{ type: 'tab' }])).find((t) => t.url === page.url())
  assert.ok(target, JSON.stringify(await targets([{ type: 'tab' }])))
  await cdp.send('Extensions.triggerAction', { id, targetId: target.targetId })
  await wait(300)
}
try {
  const sw = c.waitForEvent('serviceworker')
  ;({ id } = await cdp.send('Extensions.loadUnpacked', { path: path.resolve('Interline') }))
  worker = await sw
  console.log('Chrome', browser.version(), 'loaded Interline')
  const base = 'chrome-extension://' + id + '/'
  await worker.evaluate(() => {
    globalThis.logs = []
    globalThis.delay = 40
    globalThis.fetch = async (url, opts) => {
      if (opts.method === 'GET') {
        if (url.includes('openai.com'))
          return Response.json({
            data: [{ id: 'gpt-5-mini' }, { id: 'gpt-4o-mini' }, { id: 'gpt-4o-audio-preview' }],
          })
        return Response.json({
          models: [{ name: 'models/gemini-3.6-flash', supportedGenerationMethods: ['generateContent'] }],
        })
      }
      const body = JSON.parse(opts.body)
      const open = !!body.input
      const items = JSON.parse(body.input || body.contents[0].parts[0].text)
      logs.push({
        url,
        items,
        level: body.reasoning?.effort || body.generationConfig?.thinkingConfig?.thinkingLevel,
      })
      await new Promise((r) => setTimeout(r, delay))
      opts.signal.throwIfAborted()
      const rows =
        items
          .toReversed()
          .filter(
            ({ text }) =>
              !['Different', 'Manual cue'].includes(text) ||
              logs.flatMap((x) => x.items).filter((x) => x.text === text).length > 1,
          )
          .map(({ id, text }) =>
            JSON.stringify({
              id,
              text:
                text === 'Unsafe'
                  ? '<img src=x onerror=alert(1)>'
                  : '译' + (open ? text.replace('⟦P0⟧', '') : text),
            }),
          )
          .join('\n') + '\n'
      const event = (x) => 'data: ' + JSON.stringify(x) + '\r\n\r\n'
      const data = open
        ? event({ type: 'response.output_text.delta', delta: rows }) +
          event({ type: 'response.completed' })
        : event({ candidates: [{ content: { parts: [{ text: rows }] }, finishReason: 'STOP' }] })
      return new Response(data)
    }
  })
  tab = c.pages()[0]
  await tab.goto('https://local.test/one')
  other = await c.newPage()
  await other.goto('https://local.test/two')
  options = await c.newPage()
  await options.goto(base + 'options.html')
  await options.waitForSelector('#OpenAIKey')
  await toolbar(tab)
  let seq = 0
  async function attach() {
    const target = (await targets()).find((t) => t.url === base + 'popup.html')
    assert.ok(target, 'popup not found')
    const { sessionId } = await cdp.send('Target.attachToTarget', {
      targetId: target.targetId,
      flatten: false,
    })
    return async (expression, method = 'Runtime.evaluate') => {
      const id = ++seq
      const reply = new Promise((resolve) => {
        const listener = (e) => {
          if (e.sessionId !== sessionId || JSON.parse(e.message).id !== id) return
          cdp.off('Target.receivedMessageFromTarget', listener)
          resolve(JSON.parse(e.message))
        }
        cdp.on('Target.receivedMessageFromTarget', listener)
      })
      const params =
        method === 'Runtime.evaluate' ? { expression, returnByValue: true, awaitPromise: true } : {}
      await cdp.send('Target.sendMessageToTarget', {
        sessionId,
        message: JSON.stringify({ id, method, params }),
      })
      const response = await reply
      if (response.error || response.result.exceptionDetails) throw Error(JSON.stringify(response))
      return method === 'Runtime.evaluate' ? response.result.result.value : response.result.data
    }
  }
  popup = await attach()
  assert.equal(await worker.evaluate(() => logs.length), 0)
  assert.match(await popup('document.body.innerText'), /先连接/)
  await options.bringToFront()
  await options.click('#OpenAIRefresh')
  await options.getByText(/请先输入有效的 API 密钥/).waitFor()
  assert.equal(await options.locator('#OpenAI option').count(), 15)
  assert.equal(await options.locator('#Gemini option').count(), 9)
  assert.equal(await options.inputValue('#concurrency'), '8')
  assert.equal(await options.locator('#concurrency option').count(), 32)
  assert.ok(await options.isChecked('#adaptive'))
  await options.selectOption('#OpenAI', 'gpt-5-mini')
  assert.match(await options.locator('#OpenAIEffort option:checked').innerText(), /Minimal/)
  await options.selectOption('#OpenAIEffort', 'high')
  await options.fill('#OpenAIKey', 'fake-session-only')
  await options.selectOption('#OpenAI', 'gpt-5.4-mini')
  assert.match(await options.locator('#OpenAIEffort option:checked').innerText(), /None/)
  await options.click('#OpenAIRefresh')
  await options.getByText(/账户返回 2 个候选模型/).waitFor()
  assert.equal(await options.inputValue('#OpenAI'), 'gpt-5.4-mini')
  assert.equal(await options.locator('#OpenAI option[value="gpt-5-mini"]').count(), 1)
  await options.selectOption('#OpenAI', 'gpt-4o-mini')
  assert.ok(await options.isDisabled('#OpenAIEffort'))
  await options.fill('#GeminiKey', 'test-gem-session')
  await options.selectOption('#Gemini', 'gemini-3.1-flash-lite')
  await options.selectOption('#GeminiEffort', 'medium')
  await options.uncheck('#adaptive')
  await options.selectOption('#concurrency', '32')
  await options.selectOption('#service', 'OpenAI')
  await options.click('#save')
  await options.getByText('设置已保存').waitFor()
  await options.reload()
  await options.waitForSelector('#OpenAI option[value="gpt-4o-mini"]', { state: 'attached' })
  assert.equal(await options.inputValue('#OpenAI'), 'gpt-4o-mini')
  assert.equal(await options.inputValue('#GeminiEffort'), 'medium')
  assert.equal(await options.inputValue('#concurrency'), '32')
  assert.ok(!(await options.isChecked('#adaptive')))
  await options.check('#adaptive')
  await options.selectOption('#concurrency', '8')
  await options.click('#GeminiRefresh')
  await options.getByText(/账户返回 1 个候选模型/).waitFor()
  await options.selectOption('#OpenAI', 'gpt-5.4-mini')
  await options.selectOption('#Gemini', 'gemini-3.6-flash')
  await options.click('#save')
  await options.getByText('设置已保存').waitFor()
  await options.reload()
  await options.waitForSelector('#OpenAIClear')
  assert.equal(await options.inputValue('#OpenAI'), 'gpt-5.4-mini')
  await options.screenshot({ path: out + 'options.png', fullPage: true })
  for (const tabName of ['reading', 'sub', 'writing', 'data', 'general']) {
    await options.click('[data-tab=' + tabName + ']')
    await options.screenshot({ path: out + tabName + '.png', fullPage: true })
    assert.ok(await options.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  }
  await options.setViewportSize({ width: 480, height: 780 })
  await options.screenshot({ path: out + 'small.png', fullPage: true })
  assert.ok(await options.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await options.setViewportSize({ width: 1280, height: 720 })
  console.log('PASS account models, selection persistence, tabs and narrow layout')
  await options.emulateMedia({ colorScheme: 'dark' })
  assert.equal(
    await options.evaluate(() => getComputedStyle(document.body).backgroundColor),
    'rgb(21, 27, 27)',
  )
  await options.screenshot({ path: out + 'dark.png', fullPage: true })
  await options.emulateMedia({ colorScheme: 'light' })
  await toolbar(tab)
  popup = await attach()
  assert.equal(
    await popup(
      "chrome.runtime.sendMessage({type:'revealKey',service:'OpenAI'}).then(r=>Boolean(r?.key),()=>false)",
    ),
    false,
  )
  assert.equal(await worker.evaluate(() => logs.length), 0)
  await writeFile(out + 'popup.png', Buffer.from(await popup('', 'Page.captureScreenshot'), 'base64'))
  const click = (selector) => popup('document.querySelector(' + JSON.stringify(selector) + ').click()')
  const logs = () => worker.evaluate(() => logs)
  await click('#page')
  await wait(850)
  const all = async () => (await logs()).flatMap((x) => x.items)
  const count = async () => (await logs()).length
  const waitFor = async (fn, msg) => {
    for (let i = 0; i < 75; i++) {
      if (await fn()) return
      await wait(60)
    }
    throw Error(msg)
  }
  const finished = () =>
    waitFor(
      async () => (await popup('document.querySelector("#state").textContent')) === '等待新内容',
      'page unfinished',
    )
  await finished()
  assert.equal((await all()).filter((x) => x.text === 'Repeat').length, 1)
  assert.ok((await logs()).every((x) => x.level === 'none'))
  assert.ok((await logs()).some((x) => x.items.length === 1 && x.items[0].id === 'i1'))
  assert.ok(!JSON.stringify(await logs()).includes('never submit'))
  assert.ok(!JSON.stringify(await logs()).includes('npm test'))
  assert.equal(await other.locator('[data-interline]').count(), 0)
  assert.equal(
    await worker.evaluate(async () => (await chrome.tabs.query({})).filter((t) => !t.url).length),
    1,
  )
  assert.match(await tab.title(), /译Original/)
  assert.equal(await tab.locator('#evil img').count(), 0)
  assert.match(await tab.innerText('#evil'), /<img/)
  assert.equal((await all()).filter((x) => x.text.startsWith('Visit ⟦')).length, 2)
  assert.match(await tab.innerText('#mix > [data-interline]'), /译Visit.*npm test.*\$x\^2\$/)
  assert.doesNotMatch(await tab.innerText('#mix'), /[⟦⟧]/)
  const initial = await count()
  await click('[data-value="only"]')
  await wait(300)
  assert.equal(await tab.innerText('h1'), '译Hello')
  assert.equal(await tab.innerText('code'), 'npm test')
  assert.equal(await tab.locator('#mix a').count(), 1)
  await tab.hover('h1')
  assert.equal(await tab.innerText('h1'), 'Hello')
  await tab.click('#clicks')
  assert.equal(await tab.evaluate(() => window.count), 1)
  await click('[data-value="both"]')
  await wait(300)
  assert.equal(await count(), initial)
  assert.match(await tab.innerText('h1'), /Hello\n译Hello/)
  console.log('PASS two tabs, mode, hover, events, mixed DOM, safe text')
  await tab.evaluate(() => {
    location.hash = 'more'
    const a = document.querySelector('article')
    for (const t of ['Repeat', 'Another', 'Another']) {
      const p = document.createElement('p')
      p.textContent = t
      a.append(p)
    }
  })
  await waitFor(async () => (await tab.innerText('article')).includes('译Another'), 'append')
  assert.equal((await all()).filter((x) => x.text === 'Another').length, 1)
  assert.equal((await all()).filter((x) => x.text === 'Repeat').length, 1)
  await worker.evaluate(() => (globalThis.delay = 330))
  const change = (txt) =>
    tab.evaluate((txt) => (document.querySelector('#changing').textContent = txt), txt)
  await change('Late')
  await wait(170)
  await change('Newest')
  await waitFor(async () => (await tab.innerText('#changing')).includes('译Newest'), 'reuse')
  assert.doesNotMatch(await tab.innerText('#changing'), /Late/)
  await click('#pause')
  await wait(160)
  const before = await count()
  await change('While paused')
  await wait(350)
  assert.equal(await count(), before)
  await click('#pause')
  await waitFor(async () => (await tab.innerText('#changing')).includes('译While paused'), 'resume')
  await change('Cancel this')
  await wait(180)
  await click('#cancel')
  await wait(400)
  assert.equal(await tab.innerText('#changing'), 'Cancel this')
  assert.match(await tab.innerText('h1'), /译Hello/)
  await click('#restore')
  await wait(150)
  assert.equal(await tab.title(), 'Original title')
  assert.equal(await tab.locator('[data-interline]').count(), 0)
  assert.equal(await tab.innerText('#mix'), 'Visit Ian and Jiwoo with npm test plus $x^2$.')
  await tab.focus('#clicks')
  await tab.keyboard.press('Enter')
  assert.equal(await tab.evaluate(() => window.count), 2)
  console.log('PASS dynamic, anchor, pause, resume, cancel, restore')
  await change('Old comment')
  await worker.evaluate(() => (globalThis.delay = 20))
  const cached = await count()
  await click('#page')
  await wait(500)
  await finished()
  assert.equal(await count(), cached)
  await tab.evaluate(() => {
    document.title = 'Site change'
    history.pushState({}, '', '/another')
    document.querySelector('h1').textContent = 'Different'
  })
  await wait(500)
  assert.equal(await tab.title(), 'Site change')
  assert.equal(await tab.locator('[data-interline]').count(), 0)
  assert.equal(await count(), cached)
  await click('#selection')
  await wait(200)
  await tab.evaluate(() => {
    const r = document.createRange()
    r.selectNodeContents(document.querySelector('h1'))
    getSelection().addRange(r)
  })
  await waitFor(async () => (await count()) === cached + 2, 'selection repair')
  await tab.getByText('译Different', { exact: true }).waitFor()
  assert.deepEqual((await logs()).at(-1).items, [{ id: 'i1', text: 'Different' }])
  await tab.evaluate(() => {
    getSelection().removeAllRanges()
    document.querySelector('textarea').select()
  })
  await wait(350)
  assert.equal(await count(), cached + 2)
  await click('#restore')
  await wait(150)
  console.log('PASS cache, SPA cleanup, selection only, form exclusion')
  await options.bringToFront()
  await options.click('[data-tab=data]')
  const download = options.waitForEvent('download')
  await options.click('#export')
  const { readFile } = await import('node:fs/promises')
  const exported = JSON.parse(await readFile(await (await download).path(), 'utf8'))
  assert.ok(!JSON.stringify(exported).includes('fake-session-only'))
  const bad = { ...exported, apiKey: 'bad', target: 'Deutsch' }
  await options.setInputFiles('#file', {
    name: 'bad.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(bad)),
  })
  await options.getByText(/配置无效/).waitFor()
  const local = () => worker.evaluate(() => chrome.storage.local.get(null))
  assert.deepEqual((await local()).settings, exported)
  assert.doesNotMatch(JSON.stringify(await local()), /fake-session-only|test-gem-session/)
  assert.doesNotMatch(await tab.content(), /fake-session-only|test-gem-session/)
  await options.click('#clear')
  await options.getByText('译文缓存已清空').waitFor()
  assert.deepEqual(Object.keys(await local()).sort(), [
    'credential:Gemini',
    'credential:OpenAI',
    'settings',
  ])
  const config = structuredClone(exported)
  config.caption.color = '#fef123'
  config.service = 'Gemini'
  config.context = true
  Object.assign(config.style, {
    fade: true,
    weight: 600,
    font: 'serif',
    size: 120,
    color: '#134560',
    bg: '#aaccff',
    line: true,
    border: true,
    space: 14,
    gap: 12,
  })
  config.prompt = 2
  await options.setInputFiles('#file', {
    name: 'good.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(config)),
  })
  await options.getByText(/配置已导入/).waitFor()
  assert.deepEqual((await local()).settings, config)
  console.log('PASS local key isolation, export, invalid/valid import, cache purge')
  await tab.goto('https://local.test/empty')
  await toolbar(tab)
  popup = await attach()
  await click('[data-value=article]')
  await click('#page')
  await wait(200)
  assert.match(await popup('document.body.innerText'), /未找到可靠正文/)
  await tab.goto('https://local.test/one')
  await toolbar(tab)
  popup = await attach()
  await click('[data-value=article]')
  await worker.evaluate(() => (globalThis.delay = 250))
  const n = await count()
  await click('#page')
  await wait(100)
  await options.bringToFront()
  await waitFor(async () => (await tab.innerText('#changing')).includes('译Old comment'), 'popup close')
  await wait(250)
  await toolbar(tab)
  popup = await attach()
  await finished()
  assert.equal(await tab.title(), 'Original title')
  assert.equal(await tab.innerText('nav'), 'Menu')
  assert.equal(await tab.innerText('footer'), 'About')
  assert.ok(
    (await logs())
      .slice(n)
      .every((x) => x.url.includes('generativelanguage.googleapis.com') && x.level === 'MINIMAL'),
  )
  assert.ok((await logs()).slice(n).some((x) => x.items.some((i) => i.reference)))
  assert.equal(
    await tab
      .locator('h1 span')
      .first()
      .evaluate((el) => el.style.opacity),
    '0.55',
  )
  assert.deepEqual(
    await tab
      .locator('h1 > [data-interline]')
      .evaluate(({ style: s }) => [
        s.fontFamily,
        s.fontSize,
        s.fontWeight,
        s.color,
        s.backgroundColor,
        s.borderLeftStyle,
        s.borderTopStyle,
        s.marginTop,
        s.marginBottom,
      ]),
    ['serif', '120%', '600', 'rgb(19, 69, 96)', 'rgb(170, 204, 255)', 'solid', 'solid', '12px', '14px'],
  )
  await tab.reload()
  await wait(300)
  assert.equal(await tab.locator('[data-interline]').count(), 0)
  console.log('PASS article scope, close/reopen, Gemini, context, fade, refresh')
  await worker.evaluate(() => (globalThis.delay = 20))
  await tab.goto('https://www.youtube.com/watch?v=fixture')
  await toolbar(tab)
  popup = await attach()
  await click('#caption')
  const cue = '#movie_player [data-interline]'
  await tab.waitForSelector(cue)
  assert.equal(await tab.innerText(cue), '译Manual cue')
  assert.equal((await all()).filter((x) => x.text === 'Manual cue').length, 2)
  assert.equal(await tab.locator(cue).evaluate((el) => el.style.color), 'rgb(254, 241, 35)')
  await tab.evaluate(() => document.querySelector('#movie_player').requestFullscreen())
  await wait(200)
  assert.ok(await tab.isVisible(cue))
  await tab.evaluate(() => document.exitFullscreen())
  await tab.evaluate(() => {
    document.querySelector('video').dispatchEvent(new Event('seeking'))
    document.querySelector('.ytp-caption-segment').textContent = 'Auto cue'
  })
  await tab.getByText('译Auto cue', { exact: true }).waitFor()
  await tab.evaluate(() => document.querySelector('.caption-window').remove())
  await wait(800)
  assert.equal(await tab.locator(cue).count(), 0)
  assert.match(await popup('document.body.innerText'), /无可读字幕/)
  await tab.evaluate(() => history.pushState({}, '', '/watch?v=next'))
  await wait(450)
  await tab.evaluate(() =>
    document
      .querySelector('#movie_player')
      .insertAdjacentHTML('beforeend', '<span class="ytp-caption-segment">Next</span>'),
  )
  await wait(450)
  assert.equal(await tab.locator(cue).count(), 0)
  console.log('PASS local YouTube fixture, CC, seek, fullscreen, unavailable, video change')
  await tab.goto('https://local.test/one')
  await toolbar(tab)
  popup = await attach()
  await worker.evaluate(() => (globalThis.delay = 480))
  await click('#page')
  await wait(150)
  await popup(
    'document.querySelector("#service").value="OpenAI";document.querySelector("#service").dispatchEvent(new Event("change"))',
  )
  await wait(600)
  assert.equal(await tab.locator('[data-interline]').count(), 0)
  assert.equal((await local()).settings.service, 'OpenAI')
  await worker.evaluate(() => (globalThis.delay = 30))
  await click('#page')
  await wait(750)
  await finished()
  const saved = await count()
  await click('#restore')
  await wait(150)
  await worker.evaluate(async () => {
    const data = await chrome.storage.local.get(null)
    for (const [k, v] of Object.entries(data)) if (k.startsWith('translation:')) v.time = 1
    await chrome.storage.local.set(data)
  })
  await click('#page')
  await wait(700)
  await finished()
  assert.ok((await count()) > saved)
  const beforeEdit = await count()
  await options.bringToFront()
  await options.reload()
  await options.click('[data-tab=writing]')
  await options.fill('#text', 'Translate faithfully. Keep names.')
  await options.click('#save')
  await options.getByText('设置已保存').waitFor()
  assert.equal(await tab.locator('[data-interline]').count(), 0)
  await toolbar(tab)
  popup = await attach()
  await click('#page')
  await wait(700)
  await finished()
  assert.ok((await count()) > beforeEdit)
  console.log('PASS in-flight engine switch, expired cache, edited prompt')
  // Stop the actual extension worker while a delayed request is outstanding.
  const target = (await targets()).find(
    (t) => t.type === 'service_worker' && t.url === base + 'worker.js',
  )
  await worker.evaluate(() => (globalThis.delay = 10000))
  await change('Before worker restart')
  await waitFor(async () => (await all()).at(-1).text === 'Before worker restart', 'request started')
  await cdp.send('Target.closeTarget', { targetId: target.targetId })
  await wait(1500)
  // The next popup status call wakes a new worker without replaying the request.
  assert.equal(await tab.innerText('#changing'), 'Before worker restart')
  assert.match(await tab.innerText('h1'), /译Hello/)
  assert.equal(await popup('document.querySelector("#state").textContent'), '已中断')
  await click('#restore')
  await wait(200)
  assert.equal(await tab.locator('[data-interline]').count(), 0)
  console.log('PASS worker interruption and restore')
  assert.deepEqual(errors, [])
} finally {
  if (errors.length) console.log(errors)
  await c.close()
}
