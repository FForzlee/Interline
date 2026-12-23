import './profile.mjs'
import { chromium } from 'playwright-core'
import { mkdir } from 'node:fs/promises'
import assert from 'node:assert/strict'
import path from 'node:path'

const context = await chromium.launchPersistentContext('', {
  channel: 'chrome',
  headless: true,
  viewport: { width: 1440, height: 900 },
  args: ['--enable-unsafe-extension-debugging', '--host-resolver-rules=MAP * ~NOTFOUND'],
  ignoreDefaultArgs: ['--disable-extensions'],
})
const out = 'test-results/'
await mkdir(out, { recursive: true })
const errors = []
context.on('weberror', (e) => errors.push(e.error().message))
try {
  const driver = await context.browser().newBrowserCDPSession()
  const started = context.waitForEvent('serviceworker')
  const { id } = await driver.send('Extensions.loadUnpacked', { path: path.resolve('Interline') })
  const worker = await started
  const page = context.pages()[0]
  page.setDefaultTimeout(3000)
  await page.goto('chrome-extension://' + id + '/options.html')
  await page.waitForSelector('#GeminiKey')
  await page.screenshot({ path: out + 'setup.png', fullPage: true })
  assert.ok(await page.isHidden('#OpenAIReveal'))
  await page.waitForSelector('#OpenAI option[value="gpt-5.4-mini"]', { state: 'attached' })
  await page.fill('#OpenAIKey', 'fixture-oa')
  await page.fill('#GeminiKey', 'fixture-g')
  await page.selectOption('#OpenAI', 'gpt-5.4-mini')
  await page.selectOption('#Gemini', 'gemini-3.6-flash')
  await page.selectOption('#service', 'OpenAI')
  await page.click('#save')
  await page.waitForSelector('#feedback:not(:empty)')
  assert.equal(await page.innerText('#feedback'), '设置已保存')
  await page.reload()
  await page.waitForSelector('#GeminiClear')
  assert.ok(
    await page.evaluate(
      async () =>
        !JSON.stringify(await chrome.runtime.sendMessage({ type: 'load' })).includes('fixture-'),
    ),
  )
  const expectHidden = async () => {
    assert.ok(
      await page.evaluate(() =>
        [...document.querySelectorAll('.saved-key')].every(
          (e) => e.hidden && !e.querySelector('code').textContent,
        ),
      ),
    )
  }
  const reveal = async (name) => {
    await page.click('#' + name + 'Reveal')
    await page.waitForSelector('#' + name + 'Saved')
    const ok = await page.evaluate(
      (n) =>
        document.querySelector('#' + n + 'Saved code').textContent ===
        (n === 'OpenAI' ? 'fixture-oa' : 'fixture-g'),
      name,
    )
    assert.ok(ok, 'saved value mismatch')
  }
  await expectHidden()
  await reveal('OpenAI')
  assert.equal(await page.inputValue('#OpenAIKey'), '')
  await page.click('#OpenAIReveal')
  await expectHidden()
  await page.fill('#OpenAIKey', 'unsaved-draft')
  await reveal('OpenAI')
  assert.equal(await page.inputValue('#OpenAIKey'), 'unsaved-draft')
  await reveal('Gemini')
  assert.ok(await page.isHidden('#OpenAISaved'))
  await page.keyboard.press('Escape')
  await expectHidden()
  await page.fill('#OpenAIKey', '')
  await reveal('OpenAI')
  await page.click('[data-tab=writing]')
  await expectHidden()
  await page.click('[data-tab=general]')
  await reveal('Gemini')
  const second = await context.newPage()
  await second.bringToFront()
  await page.waitForSelector('#GeminiSaved', { state: 'hidden' })
  await expectHidden()
  await second.close()
  await page.bringToFront()
  await reveal('Gemini')
  await page.click('#GeminiClear')
  await page.waitForSelector('#GeminiReveal', { state: 'hidden' })
  await expectHidden()
  await page.fill('#GeminiKey', 'fixture-g')
  await page.click('#save')
  await page.getByText('设置已保存').waitFor()
  await reveal('Gemini')
  await page.reload()
  await page.waitForSelector('#GeminiReveal')
  await expectHidden()
  assert.ok(
    await worker.evaluate(
      async () => !JSON.stringify(await chrome.storage.local.get(null)).includes('fixture-'),
    ),
  )
  console.log('PASS saved key reveal, separate drafts, hiding, clearing and storage isolation')
  const cdp = await context.newCDPSession(page)
  await cdp.send('DOM.enable')
  await cdp.send('CSS.enable')
  const { root } = await cdp.send('DOM.getDocument')
  for (const selector of [
    '#heading',
    '.provider label',
    'nav button',
    '#general p',
    '#OpenAI',
    '#OpenAIEffort',
    '#target',
  ]) {
    const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector })
    const { fonts } = await cdp.send('CSS.getPlatformFontsForNode', { nodeId })
    const metrics = await page
      .locator(selector)
      .first()
      .evaluate((el) => {
        const s = getComputedStyle(el)
        return [s.fontSize, s.lineHeight, s.fontWeight, s.paddingLeft, s.appearance].join(' ')
      })
    console.log(selector, metrics, fonts.map((f) => f.familyName).join(','))
  }
  await page.screenshot({ path: out + 'desktop.png', fullPage: true })
  if (
    await page.evaluate(
      () => getComputedStyle(document.querySelector('#OpenAI')).appearance === 'base-select',
    )
  ) {
    for (const key of ['OpenAI', 'GeminiEffort', 'target']) {
      await page.click('#' + key)
      await page.waitForSelector('#' + key + ':open')
      await page.screenshot({ path: out + key + '-picker.png', animations: 'disabled' })
      await page.keyboard.press('Escape')
      assert.equal(await page.locator('#' + key).evaluate((el) => el.matches(':open')), false)
    }
  }
  const originalModel = await page.inputValue('#OpenAI')
  if (await page.evaluate(() => CSS.supports('appearance', 'base-select'))) {
    await page.click('#OpenAI')
    await page.locator('#OpenAI option[value="gpt-5-mini"]').click()
    assert.equal(await page.inputValue('#OpenAI'), 'gpt-5-mini')
    await page.selectOption('#OpenAI', originalModel)
    await page.emulateMedia({ colorScheme: 'dark' })
    await page.click('#Gemini')
    await page.screenshot({ path: out + 'dark-picker.png', animations: 'disabled' })
    await page.keyboard.press('Escape')
    await page.emulateMedia({ colorScheme: 'light' })
  }
  for (const [width, height] of [
    [1440, 900],
    [1280, 720],
    [980, 720],
    [768, 850],
    [480, 780],
    [360, 750],
  ]) {
    await page.setViewportSize({ width, height })
    for (const name of ['general', 'reading', 'writing', 'sub', 'data']) {
      await page.click('[data-tab=' + name + ']')
      assert.ok(
        await page.evaluate(
          () => document.querySelector('nav').scrollWidth <= document.querySelector('nav').clientWidth,
        ),
        'nav overflow at ' + width,
      )
      assert.ok(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        'horizontal overflow ' + name + ' at ' + width,
      )
      const broken = await page.evaluate(() =>
        Array.from(document.querySelectorAll('button,select,input'))
          .filter(
            (el) =>
              el.offsetWidth > 0 &&
              el.getBoundingClientRect().right > innerWidth + 1 &&
              !el.closest('nav'),
          )
          .map((el) => el.id),
      )
      assert.deepEqual(broken, [], name + ' ' + width)
      const layout = await page.evaluate(() =>
        Array.from(document.querySelectorAll('select'))
          .filter((el) => el.offsetWidth > 0)
          .map((el) => {
            const s = getComputedStyle(el)
            return {
              id: el.id,
              delta:
                el.clientHeight -
                parseFloat(s.paddingTop) -
                parseFloat(s.paddingBottom) -
                parseFloat(s.lineHeight),
              arrow: s.backgroundImage !== 'none' || el.disabled,
              appearance: s.appearance,
            }
          }),
      )
      for (const item of layout) {
        assert.ok(item.arrow, item.id + ' missing arrow')
        if (item.appearance === 'base-select') assert.equal(item.delta, 0, item.id + ' text alignment')
      }
      if (width === 360 || width === 1440)
        await page.screenshot({ path: out + name + '-' + width + '.png', fullPage: true })
    }
  }
  assert.deepEqual(errors, [])
  console.log('PASS settings layout at six widths')
} finally {
  await context.close()
}
