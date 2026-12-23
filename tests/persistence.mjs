import { withProfile } from './profile.mjs'
import { chromium } from 'playwright-core'
import assert from 'node:assert/strict'
import path from 'node:path'

await withProfile(async (profile) => {
  let id
  for (let phase = 0; phase < 3; phase++) {
    const context = await chromium.launchPersistentContext(profile, {
      channel: 'chrome',
      headless: true,
      args: ['--enable-unsafe-extension-debugging', '--host-resolver-rules=MAP * ~NOTFOUND'],
      ignoreDefaultArgs: ['--disable-extensions'],
    })
    try {
      const cdp = await context.browser().newBrowserCDPSession()
      const manager = context.pages()[0]
      await manager.goto('chrome://extensions/')
      manager.setDefaultTimeout(5000)
      const developer = manager.locator('#devMode')
      if ((await developer.getAttribute('aria-checked')) !== 'true') await developer.click()
      const installed = (await cdp.send('Extensions.getExtensions')).extensions.find(
        (x) => x.id === id && x.enabled,
      )
      const extension =
        installed ?? (await cdp.send('Extensions.loadUnpacked', { path: path.resolve('Interline') }))
      id ??= extension.id
      assert.equal(extension.id, id)
      const url = 'chrome-extension://' + id + '/options.html'
      let page = await context.newPage()
      page.setDefaultTimeout(5000)
      async function open() {
        await page.goto(url)
        await page.waitForSelector('#OpenAI option[value="gpt-5.4-mini"]', { state: 'attached' })
        await page.bringToFront()
      }
      async function check(name, expected) {
        assert.equal(await page.inputValue('#' + name + 'Key'), '')
        assert.ok(await page.isHidden('#' + name + 'Saved'))
        if (!expected) {
          assert.ok(await page.isHidden('#' + name + 'Reveal'))
          return
        }
        await page.click('#' + name + 'Reveal')
        await page.waitForSelector('#' + name + 'Saved')
        assert.ok(
          await page.evaluate(
            ({ name, expected }) =>
              document.querySelector('#' + name + 'Saved code').textContent === expected,
            { name, expected },
          ),
        )
        await page.keyboard.press('Escape')
      }
      async function save() {
        await page.click('#save')
        await page.getByText('设置已保存').waitFor()
      }
      await open()
      if (!phase) {
        await page.fill('#OpenAIKey', 'fixture-original')
        await page.fill('#GeminiKey', 'fixture-other')
        await page.selectOption('#OpenAI', 'gpt-5.4-mini')
        await page.selectOption('#Gemini', 'gemini-3.6-flash')
        await page.selectOption('#service', 'OpenAI')
        await save()
        const running = context
          .serviceWorkers()
          .find((w) => w.url().startsWith('chrome-extension://' + id + '/'))
        assert.ok(running)
        const stopped = running.waitForEvent('close', { timeout: 6000 })
        await page.evaluate(async () => {
          await chrome.storage.session.set({ reloadTest: true })
          chrome.runtime.reload()
        })
        await stopped
        for (let i = 0; i < 50; i++) {
          if (
            (await cdp.send('Extensions.getExtensions')).extensions.some(
              (entry) => entry.id === id && entry.enabled,
            )
          )
            break
          await new Promise((resolve) => setTimeout(resolve, 100))
        }
        page = await context.newPage()
        page.setDefaultTimeout(5000)
        await open()
        assert.equal(
          await page.evaluate(async () => (await chrome.storage.session.get('reloadTest')).reloadTest),
          undefined,
        )
        await check('OpenAI', 'fixture-original')
        await check('Gemini', 'fixture-other')
        console.log('PASS both providers survive chrome.runtime.reload()')
      } else if (phase === 1) {
        await check('OpenAI', 'fixture-original')
        await check('Gemini', 'fixture-other')
        assert.equal(await page.inputValue('#service'), 'OpenAI')
        const worker = context
          .serviceWorkers()
          .find((w) => w.url().startsWith('chrome-extension://' + id + '/'))
        await worker.evaluate(() => {
          globalThis.fetch = async (url, opts) => {
            if (opts.headers.Authorization !== 'Bearer fixture-original')
              return new Response(null, { status: 401 })
            return Response.json({ data: [{ id: 'gpt-5-mini' }] })
          }
        })
        await page.click('#OpenAIRefresh')
        await page.getByText(/账户返回 1 个候选模型/).waitFor()
        await page.fill('#OpenAIKey', 'fixture-replaced')
        await save()
        await page.click('#GeminiClear')
        await page.waitForSelector('#GeminiReveal', { state: 'hidden' })
        await page.click('[data-tab=data]')
        await page.click('#clear')
        await page.getByText('译文缓存已清空').waitFor()
        console.log('PASS both providers restored after closing and reopening Chrome')
      } else {
        await check('OpenAI', 'fixture-replaced')
        await check('Gemini', null)
        assert.ok(
          await page.evaluate(async () => {
            const data = await chrome.storage.local.get(null)
            const state = await chrome.runtime.sendMessage({ type: 'load' })
            return (
              !!data['credential:OpenAI']?.data &&
              !data['credential:Gemini'] &&
              !JSON.stringify([
                data,
                state,
                await chrome.storage.sync.get(null),
                await chrome.storage.session.get(null),
              ]).includes('fixture-')
            )
          }),
        )
        console.log(
          'PASS replacement, deletion, cache clearing and plaintext isolation after second restart',
        )
      }
    } finally {
      await context.close()
    }
  }
})
