import { element, ours } from './dom.js'
import { send } from './channel.js'
import { encode, decode, readable } from './protocol.js'

function single(token, kind, text, show, fail) {
  const item = encode([{ value: text }])
  if (!readable(item.text)) {
    show(text)
    return
  }
  if (item.text.length > 24000) {
    fail('文字过长，请缩小选区。')
    return
  }
  return send(
    token,
    kind,
    [{ id: 'i1', text: item.text }],
    (_, out, partial) => {
      if (!partial) show(decode(item, out)[0])
    },
    (error) => {
      if (error) fail(error)
    },
  )
}

export function selection(token, check, auto) {
  let box, request, timer, rangeText
  const events = new AbortController()
  function clear() {
    clearTimeout(timer)
    request?.close()
    box?.remove()
    box = request = null
  }
  function current() {
    const s = getSelection()
    if (!s?.rangeCount || s.isCollapsed || !s.toString().trim()) return
    const range = s.getRangeAt(0)
    for (const n of [range.startContainer, range.endContainer]) {
      const p = n.nodeType === 1 ? n : n.parentElement
      if (!p || ours(p) || p.isContentEditable || p.closest('input,textarea,[role=textbox],select'))
        return
    }
    if (document.activeElement?.matches('input,textarea,[contenteditable=true],[role=textbox]')) return
    if (range.cloneContents().querySelector('input,textarea,[contenteditable],[role=textbox]')) return
    return { value: s.toString(), rect: range.getBoundingClientRect() }
  }
  function run() {
    clear()
    if (!check()) return
    const data = current()
    if (!data) return
    rangeText = data.value
    const { rect } = data
    box = element()
    box.setAttribute('role', 'status')
    Object.assign(box.style, {
      all: 'initial',
      position: 'fixed',
      zIndex: 2147483647,
      display: 'block',
      maxWidth: 'min(360px, 85vw)',
      maxHeight: '35vh',
      overflow: 'auto',
      padding: '10px 14px',
      borderRadius: '10px',
      boxShadow: '0 4px 22px #0003',
      font: '15px/1.6 system-ui',
      background: '#143e36',
      color: 'white',
      whiteSpace: 'pre-wrap',
      overflowWrap: 'anywhere',
      left: Math.max(8, Math.min(rect.left, innerWidth - 400)) + 'px',
      top: Math.min(innerHeight * 0.56, rect.bottom + 8) + 'px',
    })
    document.documentElement.append(box)
    box.textContent = '翻译中…'
    const show = (t) => {
      if (check() && box && current()?.value === rangeText) box.textContent = t
    }
    request = single(token, 'selection', rangeText, show, show)
  }
  document.addEventListener(
    'selectionchange',
    () => {
      clear()
      if (auto) timer = setTimeout(run, 230)
    },
    { signal: events.signal },
  )
  document.addEventListener(
    'keydown',
    (e) => {
      if (e.key === 'Escape') clear()
    },
    { signal: events.signal },
  )
  if (!auto) run()
  return {
    auto,
    run,
    close() {
      clear()
      events.abort()
    },
  }
}

export function captions(token, style, check) {
  let box,
    player,
    video,
    track,
    text = '',
    request,
    debounce,
    lastTime,
    interval,
    source
  let status = '请在播放器中打开字幕，等待可用文字。'
  const events = new AbortController()
  function clear() {
    clearTimeout(debounce)
    request?.close()
    request = null
    text = ''
    box?.remove()
  }
  function read() {
    const segments = [...player.querySelectorAll('.ytp-caption-segment')].filter((e) =>
      e.checkVisibility({ visibilityProperty: true, opacityProperty: true }),
    )
    const native = [...video.textTracks].find((t) => t.mode === 'showing')
    return {
      track: native || segments[0]?.closest('.caption-window') || null,
      value: (segments.length
        ? segments.map((e) => e.innerText)
        : Array.from(native?.activeCues || [], (c) => c.text || '')
      )
        .join(' ')
        .trim(),
    }
  }
  function update() {
    if (!check()) return
    const next = document.querySelector('#movie_player,.html5-video-player')
    const media = next?.querySelector('video')
    if (media !== video || player !== next) {
      clear()
      player = next
      video = media
      if (video)
        for (const name of ['seeking', 'emptied', 'ended'])
          video.addEventListener(name, clear, { signal: events.signal })
    }
    if (!player || !video) {
      status = '找不到播放器，请在视频页重试。'
      return
    }
    if (video.seeking || video.ended) {
      clear()
      return
    }
    if (Math.abs(video.currentTime - lastTime) > 1.5 || source !== video.currentSrc) clear()
    lastTime = video.currentTime
    source = video.currentSrc
    const cue = read()
    if (cue.track === track && cue.value === text && text) {
      if (box?.isConnected && box.parentElement !== container()) container().append(box)
      return
    }
    clear()
    track = cue.track
    text = cue.value
    if (!text) {
      status = '无可读字幕，请开启 CC 或等待下一句。'
      return
    }
    status = '正在翻译当前字幕'
    debounce = setTimeout(() => {
      if (!check() || video.seeking || read().value !== text) return
      request = single(
        token,
        'caption',
        text,
        (result) => {
          if (!check() || video.seeking || read().value !== text || read().track !== track) return
          box = element()
          Object.assign(box.style, {
            all: 'initial',
            display: 'block',
            position: 'absolute',
            zIndex: 2147483646,
            pointerEvents: 'none',
            left: '50%',
            transform: 'translateX(-50%)',
            bottom: style.bottom + '%',
            width: 'max-content',
            maxWidth: '86%',
            textAlign: 'center',
            padding: '3px 10px',
            lineHeight: '1.35',
            whiteSpace: 'pre-wrap',
            overflowWrap: 'anywhere',
            fontFamily: style.font,
            fontSize: style.size + 'px',
            background: style.bg,
            color: style.color,
          })
          box.textContent = result
          container().append(box)
          status = '双语字幕已开启'
        },
        (error) => {
          status = error
        },
      )
    }, 100)
  }
  function container() {
    return document.fullscreenElement?.contains(player) || !document.fullscreenElement
      ? player
      : document.fullscreenElement
  }
  document.addEventListener('fullscreenchange', update, { signal: events.signal })
  interval = setInterval(update, 140)
  update()
  return {
    status: () => status,
    close() {
      clearInterval(interval)
      clear()
      events.abort()
    },
  }
}
