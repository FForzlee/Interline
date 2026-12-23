import './profile.mjs'
import { chromium } from 'playwright-core'
import assert from 'node:assert/strict'
import path from 'node:path'
const context = await chromium.launchPersistentContext('', {
  channel: 'chrome',
  headless: true,
  args: ['--enable-unsafe-extension-debugging', '--host-resolver-rules=MAP * ~NOTFOUND'],
  ignoreDefaultArgs: ['--disable-extensions'],
})
context.setDefaultTimeout(4000)
const errors = []
context.on('weberror', (e) => errors.push(e.error().message))
try {
  const driver = await context.browser().newBrowserCDPSession()
  const started = context.waitForEvent('serviceworker')
  const { id } = await driver.send('Extensions.loadUnpacked', { path: path.resolve('Interline') })
  const worker = await started
  await worker.evaluate(() => {
    globalThis.sent = []
    globalThis.fetch = async (url, { body }) => {
      const items = JSON.parse(JSON.parse(body).input)
      sent.push(...items)
      const delta = items.map(({ id, text }) => JSON.stringify({ id, text: '译' + text })).join('\n')
      return new Response(
        'data: ' +
          JSON.stringify({ type: 'response.output_text.delta', delta }) +
          '\n\ndata: {"type":"response.completed"}\n\n',
      )
    }
  })
  const tab = context.pages()[0]
  const ui = await context.newPage()
  await ui.goto('chrome-extension://' + id + '/options.html')
  await ui.waitForSelector('#OpenAI option[value="gpt-5.4-mini"]', { state: 'attached' })
  await ui.fill('#OpenAIKey', 'article-test-only')
  await ui.selectOption('#OpenAI', 'gpt-5.4-mini')
  await ui.selectOption('#service', 'OpenAI')
  await ui.click('[data-tab=writing]')
  await ui.check('#context')
  await ui.click('[data-tab=data]')
  await ui.fill('#days', '0')
  await ui.click('#save')
  await ui.getByText('设置已保存').waitFor()
  await tab.route('**/*', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!DOCTYPE html><title>Outside title</title><body></body>',
    }),
  )
  await tab.goto('https://fixture.test/story')
  await tab.bringToFront()
  const { targetId } = (
    await driver.send('Target.getTargets', { filter: [{ type: 'tab' }] })
  ).targetInfos.find((x) => x.url === tab.url())
  await driver.send('Extensions.triggerAction', { id, targetId })
  const tabId = await worker.evaluate(
    async () => (await chrome.tabs.query({})).find((t) => t.url?.startsWith('https://fixture.test')).id,
  )
  const command = (action, scope = 'article') =>
    ui.evaluate((data) => chrome.runtime.sendMessage(data), {
      type: 'command',
      action,
      id: tabId,
      scope,
    })
  const start = async (html) => {
    await command('restore')
    await worker.evaluate(() => {
      sent.length = 0
    })
    await tab.evaluate(
      (html) => {
        document.body.innerHTML = html
      },
      '<header>Outside header</header>' + html + '<footer>Outside footer</footer>',
    )
    return command('page')
  }
  async function verify(expected) {
    await tab.waitForFunction(
      (count) => document.querySelectorAll('body [data-interline] > [data-interline]').length >= count,
      expected.length,
    )
    const sent = await worker.evaluate(() => sent)
    assert.deepEqual(sent.map((x) => x.text).sort(), [...expected].sort())
    assert.doesNotMatch(JSON.stringify(sent), /Outside/)
    for (const text of expected) assert.ok((await tab.innerText('body')).includes('译' + text), text)
    assert.equal(await tab.title(), 'Outside title')
  }
  const story = ['Heading', 'Lead', 'First paragraph', 'Second paragraph', 'Conclusion']
  await start(
    '<main><h1>Heading</h1><nav>Outside nav</nav><p>Lead</p><article>First paragraph</article><aside>Outside aside</aside><article><p>Second paragraph</p></article><div class="ad">Outside ad</div><p>Conclusion</p><div class="recommendations"><article>Outside card</article></div></main>',
  )
  await verify(story)
  await tab.evaluate(() =>
    document
      .querySelector('main')
      .insertAdjacentHTML(
        'beforeend',
        '<section><p>New ending</p></section><div role="complementary">Outside sidebar</div>',
      ),
  )
  await verify([...story, 'New ending'])
  assert.ok(await worker.evaluate(() => sent.some((x) => x.reference)))
  console.log('PASS whole main, mixed articles and siblings, late additions, context boundaries')
  await start(
    '<div>Outside menu</div><div id="stream"><article>Short post</article><article><div class="post-content">Longer second post</div></article></div><aside><article>Outside post</article></aside>',
  )
  await verify(['Short post', 'Longer second post'])
  await tab.evaluate(() =>
    document
      .querySelector('#stream')
      .insertAdjacentHTML('beforeend', '<article>Third post</article><div>Outside control</div>'),
  )
  await verify(['Short post', 'Longer second post', 'Third post'])
  console.log('PASS separate peer articles and newly appended siblings without a main')
  await start(
    '<div class="entry-content">Chapter one</div><div class="article-body" style="display:contents"><p>Chapter two</p></div><div itemprop="articleBody">Chapter three</div><div class="sidebar"><article>Outside card</article></div>',
  )
  await verify(['Chapter one', 'Chapter two', 'Chapter three'])
  const paragraph = 'An unmarked story with enough readable words to be identified as a paragraph.'
  await start(
    '<div>Outside tools</div><section><p>' +
      paragraph +
      '</p><p>' +
      paragraph +
      ' Continued.</p></section>',
  )
  await verify([paragraph, paragraph + ' Continued.'])
  console.log('PASS alternate markup and prose fallback')
  const result = await start(
    '<div>Outside controls</div><nav><p>Outside links</p></nav><aside><article>Outside teaser</article></aside>',
  )
  assert.equal(result.status, '等待正文')
  assert.match(result.error, /未找到可靠正文/)
  assert.equal(await worker.evaluate(() => sent.length), 0)
  console.log('PASS no full-page fallback or request on ambiguous page')
  await tab.evaluate(() =>
    document.body.insertAdjacentHTML('beforeend', '<main><p>Arrived later</p></main>'),
  )
  await verify(['Arrived later'])
  assert.equal((await command('status')).state.error, '')
  const empty = await start('<main></main>')
  assert.equal(empty.status, '等待正文')
  await tab.evaluate(() => {
    document.querySelector('main').outerHTML = '<main><p>Hydrated</p></main>'
  })
  await verify(['Hydrated'])
  console.log('PASS initially missing or replaced article shell with no manual restart')
  await start(
    '<main><p>Lead</p><details><summary>Expand</summary><p>Folded</p></details><section hidden><p>Hidden block</p></section><div class="pending" style="opacity:0"><p>Delayed reveal</p></div><aside>Outside sidebar</aside></main>',
  )
  await verify(['Lead', 'Expand'])
  await tab.evaluate(() => {
    document.querySelector('details').open = true
    document.querySelector('section').hidden = false
    document.querySelector('main').insertAdjacentHTML('beforeend', '<p>New paragraph</p>')
    document.body.insertAdjacentHTML('beforeend', '<main><p>New pane</p></main>')
  })
  const expanded = ['Lead', 'Expand', 'Folded', 'Hidden block', 'New paragraph', 'New pane']
  await verify(expanded)
  // Stylesheet rules can change computed visibility without changing any DOM attribute.
  await tab.evaluate(() => {
    const sheet = new CSSStyleSheet()
    sheet.replaceSync('.pending{opacity:1!important}')
    document.adoptedStyleSheets = [sheet]
  })
  await verify([...expanded, 'Delayed reveal'])
  console.log('PASS expansion, new main pane, CSS-only reveal, no duplicate or out-of-scope requests')
  await command('pause')
  await tab.evaluate(() =>
    document.querySelector('main').insertAdjacentHTML('beforeend', '<p>Queued while paused</p>'),
  )
  await tab.waitForTimeout(250)
  assert.equal(await worker.evaluate(() => sent.length), expanded.length + 1)
  await command('resume')
  await verify([...expanded, 'Delayed reveal', 'Queued while paused'])
  await command('cancel')
  await tab.evaluate(() =>
    document.querySelector('main').insertAdjacentHTML('beforeend', '<p>Outside after cancellation</p>'),
  )
  await tab.waitForTimeout(850)
  assert.equal(await worker.evaluate(() => sent.length), expanded.length + 2)
  console.log('PASS pause, resume and cancellation for newly visible text')
  await command('restore')
  await worker.evaluate(() => {
    sent.length = 0
  })
  await tab.evaluate(() => {
    document.body.innerHTML =
      '<main><p>Opening</p><div id="scroller" style="height:90px;overflow:auto"><div style="height:1200px"></div><p style="visibility:hidden">Scrolled into view</p></div></main>'
    const el = document.querySelector('#scroller')
    el.addEventListener(
      'scroll',
      () => {
        el.querySelector('p').style.visibility = 'visible'
        el.insertAdjacentHTML('beforeend', '<p>Appended on scroll</p>')
      },
      { once: true },
    )
  })
  await command('page', 'full')
  await tab.getByText('译Opening', { exact: true }).waitFor()
  assert.ok(
    await worker.evaluate(() =>
      sent.every((row) => !row.text.includes('scroll') && !row.text.includes('Scrolled')),
    ),
  )
  await tab.evaluate(() => {
    document.querySelector('#scroller').scrollTop = 1200
  })
  for (const value of ['Scrolled into view', 'Appended on scroll']) {
    await tab.getByText('译' + value, { exact: true }).waitFor()
  }
  await tab.evaluate(() => {
    document.querySelector('#scroller').scrollTop = 0
  })
  await tab.waitForTimeout(250)
  const values = await worker.evaluate(() => sent.map((row) => row.text))
  assert.deepEqual(
    values.sort(),
    ['Opening', 'Scrolled into view', 'Appended on scroll', 'Outside title'].sort(),
  )
  console.log('PASS full-page nested scrolling reveals existing text and appends new text exactly once')
  assert.deepEqual(errors, [])
} finally {
  await context.close()
}
