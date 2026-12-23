import { excluded } from './dom.js'

const peripheral = [
  'nav,footer,aside,body > header,[role=navigation],[role=contentinfo],[role=banner],[role=complementary]',
  '[role=menu],[role=menubar],[role=toolbar],.navbar,.sidebar,#sidebar,.breadcrumb,.breadcrumbs,.pagination,.toc,.table-of-contents',
  '.ad,.ads,.advertisement,.ad-container,.ad-slot,[data-ad-slot],[id^="ad-"],[aria-label="Advertisement" i]',
  '.related-posts,.related-articles,.related-content,.recommendations,.recommended,.share-buttons,.social-share,.cookie-banner,[role=dialog]',
].join(',')
const outside = excluded + ',' + peripheral
const primary = 'main,[role=main],[role=feed],#main-content,.main-content,#mainContent'
const stories = [
  'article,[role=article],[itemprop~=articleBody]',
  '.article-body,.article-content,.article__body,.article__content,#article-body,#article-content',
  '.post-content,.post-body,.entry-content,.story-body,.story-content,.markdown-body,.prose,.post_content,.article_content',
].join(',')

function visible(el) {
  if (el.closest(outside)) return false
  while (el && getComputedStyle(el).display === 'contents') el = el.parentElement
  return el?.checkVisibility({ visibilityProperty: true, opacityProperty: true })
}

// A plain wrapper is useful only if it contains prose, not just a list of links.
function proseRoot() {
  const scores = new Map()
  for (const p of document.querySelectorAll('p,blockquote')) {
    if (p.closest(stories)) continue
    if (!visible(p) || p.closest('a,button,form')) continue
    const size = p.innerText.trim().length
    if (!size) continue
    const linked = [...p.querySelectorAll('a')].reduce((n, a) => n + a.innerText.trim().length, 0)
    if (linked > size / 2) continue
    let wrapper = p.parentElement?.closest('div,section,[role=document]')
    for (
      let i = 0;
      wrapper && i < 3;
      i++, wrapper = wrapper.parentElement?.closest('div,section,[role=document]')
    ) {
      const score = scores.get(wrapper) ?? { count: 0, chars: 0 }
      score.count++
      score.chars += size - linked
      scores.set(wrapper, score)
    }
  }
  let best,
    weight = 0
  for (const [el, { count, chars }] of scores) {
    const named = el.matches('#content,#main,.content,.article,.post,[role=document]')
    if (count < 2 && (!named || chars < 50)) continue
    if (!named && chars < 100) continue
    const score = chars + count * 20 + (named ? 60 : 0)
    if (score > weight) {
      best = el
      weight = score
    }
  }
  return best
}

export function articleArea() {
  // Keep sibling sections together. A single nested article may be only the lead or a card.
  const candidates = [...document.body.querySelectorAll(primary)]
  const mains = candidates.filter(
    (el) => !el.parentElement.closest(primary) && visible(el) && el.innerText.trim(),
  )
  // Keep the boundary live for a second main pane added or unhidden later.
  if (mains.length) return area(document.body, primary)
  // Observe sibling insertions without admitting unrelated text between the selected regions.
  const hasStories = [...document.body.querySelectorAll(stories)].some((el) => !el.closest(peripheral))
  const fallback = proseRoot()
  // Empty or hidden article shells may be hydrated without another user action.
  if (candidates.length || hasStories || fallback)
    return area(document.body, primary + ',' + stories, fallback)
  return null
}
function area(root, selector, extra) {
  return {
    root,
    boundary(el) {
      if (extra?.contains(el)) return extra
      const region = el.closest(selector)
      return region && region !== root && root.contains(region) ? region : null
    },
    includes(el) {
      return !!el && root.contains(el) && !!this.boundary(el) && !el.closest(outside)
    },
  }
}
