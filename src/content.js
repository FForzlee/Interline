import { Page } from './page.js'
import { selection, captions } from './extra.js'
import { videoPage } from './settings.js'

function route() {
  const u = new URL(location.href)
  if (videoPage(u)) return u.pathname + '?v=' + u.searchParams.get('v')
  for (const key of ['page', 'offset', 'cursor', 'comment', 'comments', 'sort', 'pageno'])
    u.searchParams.delete(key)
  return u.pathname + u.search + (/^#(!?\/|!)/.test(u.hash) ? u.hash : '')
}
function install() {
  let page, select, caption, url, main, watch, events, heading, intro, headline, loading
  function article() {
    const stories = document.querySelectorAll('article,[itemprop=articleBody],[role=article]')
    const region = document.querySelector('main,[role=main],[role=feed]')
    return (
      region || (stories.length === 1 ? stories[0] : [...stories].find((el) => el.querySelector('h1')))
    )
  }
  function restore() {
    clearInterval(watch)
    events?.abort()
    page?.restore()
    select?.close()
    caption?.close()
    page = select = caption = watch = main = heading = intro = headline = null
  }
  function check(rescan = false) {
    if (!watch) return false
    // A loading shell may be replaced before the first paragraph is available.
    if (
      page &&
      !page.stopped &&
      (loading || (page.article && page.first)) &&
      (rescan === true || (main && !main.isConnected))
    ) {
      trackArticle()
    }
    if (
      !chrome.runtime?.id ||
      url !== route() ||
      (main && !main.isConnected) ||
      (heading && !heading.isConnected && main?.querySelector('h1')) ||
      (intro && !intro.isConnected && headline && headline.data !== headline.initial)
    ) {
      restore()
      return false
    }
    return true
  }
  function trackArticle() {
    main = videoPage(location.href) ? null : article()
    loading = !!main && (!main.innerText.trim() || main.matches('[aria-busy=true],.skeleton'))
    heading = main?.querySelector('h1')
    intro = main?.querySelector('p')
    headline = null
    const node = heading && document.createTreeWalker(heading, NodeFilter.SHOW_TEXT).nextNode()
    if (node)
      headline = {
        initial: node.data,
        get data() {
          return node.isConnected ? node.data : null
        },
      }
  }
  function start() {
    if (check()) return
    url = route()
    trackArticle()
    events = new AbortController()
    watch = setInterval(check, 350)
    for (const event of ['popstate', 'hashchange'])
      window.addEventListener(event, check, { signal: events.signal })
    window.navigation?.addEventListener('currententrychange', check, { signal: events.signal })
    window.addEventListener('pagehide', restore, { signal: events.signal })
  }
  chrome.runtime.onMessage.addListener((m, sender, reply) => {
    if (sender.id !== chrome.runtime.id || sender.tab) return
    check()
    if (m.token) start()
    switch (m.action) {
      case 'page':
        page?.restore()
        page = new Page(m.token, m.prefs, check)
        break
      case 'selection':
        select?.close()
        select = selection(m.token, check, true)
        break
      case 'selected':
        if (select?.auto) select.run()
        else {
          select?.close()
          select = selection(m.token, check, false)
        }
        break
      case 'unselect':
        select?.close()
        select = null
        break
      case 'caption':
        caption?.close()
        if (videoPage(location.href)) caption = captions(m.token, m.prefs.caption, check)
        break
      case 'uncaption':
        caption?.close()
        caption = null
        break
      case 'pause':
        page?.pause()
        break
      case 'resume':
        page?.resume()
        break
      case 'cancel':
        page?.cancel()
        break
      case 'mode':
        if (['both', 'only'].includes(m.mode)) page?.mode(m.mode)
        break
      case 'restore':
        restore()
        break
    }
    reply({ ...page?.info(), selection: !!select?.auto, caption: caption?.status() })
  })
}
if (!globalThis.__interlineInstalled) {
  globalThis.__interlineInstalled = true
  install()
}
