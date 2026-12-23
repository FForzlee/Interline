import { encode, decode, readable } from './protocol.js'

export const owned = new WeakSet()
const original = new WeakSet()
export function element(tag = 'span') {
  const e = document.createElement(tag)
  owned.add(e)
  e.setAttribute('data-interline', '')
  e.translate = false
  return e
}
export function ours(node) {
  for (let p = node; p; p = p.parentNode) if (owned.has(p)) return true
  return false
}
export const excluded =
  'script,style,object,embed,dialog:not([open]),noscript,template,iframe,svg,canvas,video,audio,textarea,input,select,option,[contenteditable]:not([contenteditable=false]),[role=textbox],[hidden],[inert],[aria-hidden=true],[translate=no],.notranslate,#movie_player,.html5-video-player,.ytp-caption-window-container'
const fixedSelector =
  'pre,code,kbd,samp,var,math,mjx-container,.MathJax,.katex,.math,.formula,[role=math],[data-tex]'
const blocks =
  'p,h1,h2,h3,h4,h5,h6,li,dt,dd,td,th,caption,figcaption,blockquote,div,section,article,main,button,summary,label,nav,header,footer,aside,body,address,details,[role=button],[role=menuitem],a'
export function block(p) {
  const b = p?.closest(blocks)
  if (
    b?.matches('a') &&
    b.parentElement?.closest('p,li,td,th,h1,h2,h3,h4,h5,h6,blockquote,figcaption') &&
    !b.parentElement.closest('nav')
  )
    return b.parentElement.closest(blocks)
  return b
}
export function visibleText(p) {
  let visible = original.has(p) ? p.parentElement : p
  while (visible && getComputedStyle(visible).display === 'contents') visible = visible.parentElement
  return visible?.checkVisibility({
    visibilityProperty: true,
    opacityProperty: true,
    contentVisibilityAuto: true,
  })
}
export function collect(root, area, deferred) {
  const groups = new Map()
  if (!root?.isConnected || root.nodeType !== 1) return groups
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  for (let node; (node = walker.nextNode());) {
    if (!node.data.trim()) continue
    const p = node.parentElement
    if (!p || ours(p) || (area ? !area.includes(p) : p.closest(excluded))) continue
    const closed = p.closest('details:not([open])')
    if (closed && !closed.querySelector(':scope > summary')?.contains(p)) continue
    const fixed = p.closest(fixedSelector)
    const parent = fixed?.parentElement || p
    const container = block(parent)
    // A custom or inline article element can sit below its nearest block ancestor.
    const boundary = area?.boundary(p)
    const host = boundary && !boundary.contains(container) ? boundary : container
    if (!host || (!root.contains(host) && !host.contains(root)) || host.closest(excluded)) continue
    if (!visibleText(p)) {
      deferred.add(p)
      continue
    }
    deferred.delete(p)
    if (!groups.has(host)) groups.set(host, [])
    const list = groups.get(host)
    if (fixed && list.at(-1)?.node === fixed) continue
    const n = fixed || node
    list.push({ node: n, fixed: !!fixed, value: n.textContent })
  }
  return groups
}
export function record(host, parts) {
  const encoded = encode(parts)
  if (!readable(encoded.text)) return
  return { host, parts, ...encoded }
}
export function live(item) {
  if (item.title) return document.title === (item.written ?? item.source)
  return (
    item.host.isConnected &&
    (!item.area || item.area.includes(item.host)) &&
    item.parts.every(
      (p, i) =>
        item.host.contains(p.node) &&
        (!item.area || p.node.parentElement === item.host || item.area.includes(p.node.parentElement)) &&
        p.node.textContent === p.value &&
        (!i ||
          item.parts[i - 1].node.compareDocumentPosition(p.node) & Node.DOCUMENT_POSITION_FOLLOWING),
    )
  )
}
export function undo(item) {
  if (item.title) {
    if (item.written !== undefined && document.title === item.written) document.title = item.source
    delete item.written
    return
  }
  item.output?.remove()
  item.output = null
  item.events?.abort()
  for (const p of item.parts) {
    p.translation?.remove()
    if (p.wrap?.parentNode) p.wrap.replaceWith(...p.wrap.childNodes)
    p.wrap = p.translation = null
  }
}
function decorate(el, s) {
  Object.assign(el.style, {
    fontFamily: s.font,
    fontSize: s.size + '%',
    fontWeight: String(s.weight),
    color: s.color || 'inherit',
    backgroundColor: s.bg || 'transparent',
    border: s.border ? '1px solid currentColor' : 'none',
    padding: s.border || s.bg ? '0.14em 0.32em' : '0',
    whiteSpace: 'pre-wrap',
    overflowWrap: 'anywhere',
    textTransform: 'none',
    letterSpacing: 'normal',
  })
}
function display(el, val) {
  el.style.setProperty('display', val, 'important')
}
export function render(item, out, mode, s, partial = false) {
  if (!live(item)) return
  const values = decode(item, out)
  if (item.title) {
    if (!partial)
      document.title = item.written = mode === 'both' ? item.source + ' · ' + values[0] : values[0]
    return
  }
  if (item.output && partial) {
    item.output.textContent = values[0]
    return
  }
  undo(item)
  const { host, parts } = item
  const output = (item.output = element())
  decorate(output, s)
  output.style.margin = s.gap + 'px 0 ' + s.space + 'px'
  if (s.line) output.style.borderTop = '1px solid currentColor'
  for (const [i, p] of parts.entries()) {
    const value = values[i]
    const inline = element()
    inline.textContent = value
    if (p.fixed) inline.style.fontFamily = 'monospace'
    else {
      const parent = p.node.parentElement
      const link = parent.closest('a')
      if (parent.closest('strong,b')) inline.style.fontWeight = 'bold'
      if (parent.closest('em,i')) inline.style.fontStyle = 'italic'
      if (link && link !== host) {
        inline.style.textDecoration = 'underline'
        inline.style.cursor = 'pointer'
        inline.addEventListener('click', (e) => {
          e.stopPropagation()
          link.click()
        })
      }
      if (!partial && (mode === 'only' || s.fade)) {
        const wrap = (p.wrap = document.createElement('span'))
        original.add(wrap)
        p.node.before(wrap)
        wrap.append(p.node)
        if (mode === 'both') wrap.style.opacity = '0.55'
        else {
          const t = (p.translation = element())
          decorate(t, s)
          const edge = p.value.match(/^\s*/)[0] + value.trim() + p.value.match(/\s*$/)[0]
          t.textContent = edge
          wrap.after(t)
        }
      }
    }
    output.append(inline)
  }
  if (mode === 'both' || partial) {
    display(output, 'block')
    let last = parts.at(-1).node
    while (last.parentNode && last.parentNode !== host) last = last.parentNode
    if (last.parentNode === host) last.after(output)
  } else {
    item.events = new AbortController()
    const swap = (hover) => {
      for (const p of parts)
        if (p.wrap) {
          display(p.wrap, hover ? 'inline' : 'none')
          display(p.translation, hover ? 'none' : 'inline')
        }
    }
    swap(false)
    host.addEventListener('mouseenter', () => swap(true), { signal: item.events.signal })
    host.addEventListener('mouseleave', () => swap(false), { signal: item.events.signal })
  }
}
