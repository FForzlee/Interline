import { collect, block, live, record, render, undo, ours, visibleText } from './dom.js'
import { articleArea } from './article.js'
import { send } from './channel.js'
import { maxRetries } from './protocol.js'

export class Page {
  records = new Map()
  tasks = new Map()
  serial = 0
  first = true
  status = '翻译中'
  error = ''
  dirty = new Set()
  deferred = new Set()
  active = new Set()
  retries = new Set()
  events = new AbortController()
  constructor(token, prefs, check) {
    this.token = token
    this.prefs = prefs
    this.limit = prefs.concurrency
    this.check = check
    this.article = prefs.scope === 'article'
    this.area = this.article ? articleArea() : null
    this.root = this.area?.root ?? document.body
    this.observer = new MutationObserver((ms) => this.changed(ms))
    this.observer.observe(document.documentElement, {
      childList: true,
      characterData: true,
      subtree: true,
      attributes: true,
      attributeFilter: [
        'hidden',
        'open',
        'aria-expanded',
        'aria-busy',
        'aria-selected',
        'data-state',
        'data-expanded',
        'contenteditable',
        'aria-hidden',
        'class',
        'style',
        'role',
        'id',
        'aria-label',
        'data-ad-slot',
        'itemprop',
        'inert',
        'translate',
      ],
    })
    if (!this.article || this.area) this.scan(this.root)
    this.title()
    const invalidate = () => {
      this.ordered = null
      if (this.deferred.size && !this.visibilitySoon) {
        this.visibilitySoon = setTimeout(() => {
          this.visibilitySoon = null
          this.checkDeferred()
        }, 120)
      }
    }
    const options = { signal: this.events.signal, passive: true, capture: true }
    window.addEventListener('scroll', invalidate, options)
    window.addEventListener('resize', invalidate, options)
    document.addEventListener('visibilitychange', invalidate, options)
    for (const event of [
      'toggle',
      'transitionend',
      'animationend',
      'contentvisibilityautostatechange',
    ]) {
      document.addEventListener(
        event,
        (e) => {
          if (e.target.nodeType !== 1 || ours(e.target)) return
          if (event !== 'toggle' && !this.deferred.size) return
          this.mark(e.target)
        },
        options,
      )
    }
    this.dispatch()
  }
  info() {
    const failures = new Map()
    let done = 0,
      retrying = 0
    for (const { task } of this.records.values()) {
      if (task.result) done++
      else if (task.state === 'failed' && task.issue)
        failures.set(task.issue, (failures.get(task.issue) ?? 0) + 1)
      else if (task.attempt && !this.stopped) retrying++
    }
    const details = [...failures].map(([reason, n]) => reason + ' ' + n + ' 段').join('、')
    const status =
      this.status === '翻译中' && retrying ? '翻译中 · 补译 ' + retrying + ' 段' : this.status
    return {
      status,
      total: this.records.size,
      done,
      error: [
        this.error,
        status === '等待正文' && '未找到可靠正文，正在等待内容加载，也可切换到全页。',
        details && details + '，已保留原文。',
      ]
        .filter(Boolean)
        .join(' '),
      mode: this.prefs.mode,
      scope: this.prefs.scope,
    }
  }
  add(item, reference) {
    if (!item) return
    item.area = this.area
    if (item.text.length > 24000) {
      this.error = '个别段落超过 24,000 字符，已保留原文。'
      return
    }
    const ref = this.prefs.context && reference ? reference.slice(0, 300) : ''
    const key = JSON.stringify([item.text, ref])
    let task = this.tasks.get(key)
    if (!task) {
      const data = { id: 'i' + ++this.serial, text: item.text }
      if (ref) data.reference = ref
      task = { data, refs: new Set(), state: 'queued' }
      this.tasks.set(key, task)
    }
    if (task.state === 'retry') this.retries.add(task)
    task.refs.add(item)
    item.task = task
    this.records.set(item.host, item)
    if (task.result) this.paint(item, task.result)
  }
  paint(item, value, partial = false) {
    if (this.records.get(item.host) === item && live(item) && this.check())
      render(item, value, this.prefs.mode, this.prefs.style, partial)
  }
  remove(item) {
    undo(item)
    this.records.delete(item.host)
    item.task.refs.delete(item)
  }
  scan(root) {
    let prev = ''
    for (const [host, parts] of collect(root, this.area, this.deferred)) {
      if (!this.root.contains(host) || (this.area && !this.area.includes(host))) continue
      const old = this.records.get(host)
      if (
        old &&
        live(old) &&
        old.parts.length === parts.length &&
        parts.every((x, i) => x.node === old.parts[i].node)
      ) {
        prev = old.text
        continue
      }
      if (old) this.remove(old)
      const item = record(host, parts)
      this.add(item, prev)
      if (item) prev = item.text
    }
    this.watchDeferred()
  }
  // CSS, media queries and delayed rendering can reveal text without a DOM mutation.
  // Rotate through skipped parents only, with a fixed upper bound per pass.
  watchDeferred() {
    if (
      this.stopped ||
      document.hidden ||
      this.status === '已暂停' ||
      !this.deferred.size ||
      this.visibilityTimer
    )
      return
    this.visibilityTimer = setTimeout(() => {
      this.visibilityTimer = null
      this.checkDeferred()
    }, 650)
  }
  checkDeferred() {
    if (this.stopped || !this.deferred.size || !this.check()) return
    if (!document.hidden && this.status !== '已暂停') {
      const limit = Math.min(80, this.deferred.size)
      const iterator = this.deferred.values()
      for (let i = 0; i < limit; i++) {
        const p = iterator.next().value
        this.deferred.delete(p)
        if (!p.isConnected || !this.root.contains(p) || ours(p)) continue
        if (visibleText(p)) this.mark(p)
        else this.deferred.add(p)
      }
    }
    this.watchDeferred()
  }
  mark(p) {
    if (this.stopped || !p || p.closest('.html5-video-player,#movie_player')) return
    if (!this.root.contains(p)) {
      if (!p.contains(this.root)) return
      p = this.root
    }
    const host = block(p)
    if (host) this.dirty.add(this.root.contains(host) ? host : this.root)
    this.schedule()
  }
  schedule() {
    if (this.dirty.size && !this.timer) this.timer = setTimeout(() => this.flush(), 90)
  }
  title() {
    if (this.article) return
    const old = this.records.get(document)
    if (old && live(old)) return
    if (old) this.remove(old)
    const source = document.title
    const item = record(document, [{ value: source }])
    if (item) this.add({ ...item, title: true, source })
  }
  changed(mutations) {
    if (!this.check()) return
    for (const m of mutations) {
      if (ours(m.target)) continue
      if (m.target === document.head || document.head?.contains(m.target)) {
        if (!this.article && this.records.get(document)?.written !== document.title)
          this.dirty.add(document)
        continue
      }
      if (m.type === 'childList' && [...m.addedNodes, ...m.removedNodes].every(ours)) continue
      // Infinite lists often append whole blocks. Scan those blocks, not the entire list.
      if (
        m.type === 'childList' &&
        !m.removedNodes.length &&
        m.addedNodes.length &&
        [...m.addedNodes].every((n) => n.nodeType === 1 && block(n) === n)
      ) {
        for (const node of m.addedNodes) this.mark(node)
        continue
      }
      const p = m.target.nodeType === 1 ? m.target : m.target.parentElement
      this.mark(p)
    }
    this.schedule()
  }
  flush() {
    this.timer = null
    if (!this.check(true)) return
    this.ordered = null
    const dirty = this.dirty
    this.dirty = new Set()
    if (this.article && !this.area) {
      this.area = articleArea()
      if (!this.area) return
      this.root = this.area.root
      dirty.clear()
      dirty.add(this.root)
    }
    for (const item of this.records.values()) {
      if (!live(item) || (!item.title && !this.root.contains(item.host))) this.remove(item)
    }
    // Do not retain detached virtual list entries that never reached dispatch.
    for (const [key, task] of this.tasks)
      if (!task.refs.size && (task.state === 'queued' || task.state === 'retry')) {
        this.retries.delete(task)
        this.tasks.delete(key)
      }
    for (const host of dirty) {
      if (host === document) {
        this.title()
        continue
      }
      if (!host.isConnected) continue
      let ancestor = host.parentElement
      while (ancestor && !dirty.has(ancestor)) ancestor = ancestor.parentElement
      if (!ancestor) this.scan(host)
    }
    this.dispatch()
  }
  // Measure once per invalidation, before dispatching. Shared text inherits its nearest position.
  prioritize() {
    const height = innerHeight,
      width = innerWidth
    const ranked = []
    // Nested scrolling panels can clip a paragraph even inside the window.
    const clips = new WeakMap()
    const viewport = { left: 0, top: 0, right: width, bottom: height }
    function bounds(el) {
      if (!el || el === document.body) return viewport
      if (clips.has(el)) return clips.get(el)
      let rect = bounds(el.parentElement)
      const style = getComputedStyle(el)
      const x = style.overflowX !== 'visible',
        y = style.overflowY !== 'visible'
      if ((x || y) && style.display !== 'contents' && style.display !== 'inline') {
        const r = el.getBoundingClientRect()
        rect = {
          top: y ? Math.max(rect.top, r.top) : rect.top,
          bottom: y ? Math.min(rect.bottom, r.bottom) : rect.bottom,
          left: x ? Math.max(rect.left, r.left) : rect.left,
          right: x ? Math.min(rect.right, r.right) : rect.right,
        }
      }
      clips.set(el, rect)
      return rect
    }
    for (const task of this.tasks.values()) {
      if (task.state !== 'queued' || !task.refs.size) continue
      let score = Infinity
      for (const item of task.refs) {
        if (item.title) {
          score = Math.min(score, height)
          continue
        }
        if (!item.host.isConnected) continue
        const r = item.host.getBoundingClientRect()
        const clip = bounds(item.host.parentElement)
        const dy = Math.max(0, clip.top - r.bottom, r.top - clip.bottom)
        const dx = Math.max(0, clip.left - r.right, r.left - clip.right)
        const visible =
          Math.min(clip.bottom, r.bottom) > Math.max(clip.top, r.top) &&
          Math.min(clip.right, r.right) > Math.max(clip.left, r.left)
        const distance = visible ? Math.max(0, r.top) : height + 1 + dy + dx
        score = Math.min(score, distance)
      }
      if (Number.isFinite(score)) ranked.push({ task, score })
    }
    this.ordered = ranked.sort((a, b) => a.score - b.score).reverse()
  }
  nextBatch() {
    if (!this.ordered) this.prioritize()
    const batch = []
    let size = 0
    while (this.ordered.length) {
      const { task, score } = this.ordered.at(-1)
      if (task.state !== 'queued' || ![...task.refs].some(live)) {
        this.ordered.pop()
        continue
      }
      // Small visible batches stream independently. Never delay them with offscreen text.
      if (
        batch.length &&
        (size + task.data.text.length > 5500 || (batch[0].visible && score >= innerHeight))
      )
        break
      this.ordered.pop()
      task.visible = score < innerHeight
      task.state = 'running'
      batch.push(task)
      size += task.data.text.length
      if (this.first || batch.length === (task.visible ? 3 : 8)) break
    }
    if (batch.length) this.first = false
    // Use spare slots only after fresh work is dispatched. Retry each missed id in isolation.
    if (!batch.length) {
      for (const task of this.retries) {
        this.retries.delete(task)
        if (![...task.refs].some(live)) continue
        task.state = 'running'
        return [task]
      }
    }
    return batch
  }
  dispatch() {
    if (this.stopped || this.status === '已暂停' || !this.check()) return
    while (this.active.size < this.limit) {
      const batch = this.nextBatch()
      if (!batch.length) break
      this.status = '翻译中'
      this.launch(batch)
    }
    if (!this.active.size) {
      const failed =
        this.error || [...this.tasks.values()].some((task) => task.state === 'failed' && task.refs.size)
      this.status = failed
        ? '部分未完成'
        : this.article && !this.records.size
          ? '等待正文'
          : '等待新内容'
    }
  }
  launch(batch) {
    const channel = send(
      this.token,
      'page',
      batch.map((t) => t.data),
      (id, value, partial) => {
        const task = batch.find((t) => t.data.id === id)
        if (!task || this.stopped || !this.check()) return
        if (partial) {
          task.preview = value
          if (!task.frame)
            task.frame = requestAnimationFrame(() => {
              task.frame = null
              if (!this.stopped && task.state === 'running' && !task.result) {
                for (const item of task.refs) this.paint(item, task.preview, true)
              }
            })
          return
        }
        task.result = value
        for (const item of task.refs) this.paint(item, value)
      },
      (error, issues, attempt, limit) => {
        this.active.delete(channel)
        if (this.prefs.adaptive && limit) this.limit = limit
        for (const task of batch) {
          cancelAnimationFrame(task.frame)
          delete task.preview
          if (task.result) {
            task.state = 'done'
            continue
          }
          for (const item of task.refs) undo(item)
          const issue = issues?.[task.data.id]
          if (!error && issue && attempt < maxRetries) {
            task.attempt = attempt + 1
            task.state = 'retry'
            this.retries.add(task)
          } else {
            task.state = 'failed'
            if (!error) task.issue = issue ?? '未返回'
          }
        }
        if (error) {
          this.error = error
          this.cancel('已中断')
          return
        }
        this.dispatch()
      },
      batch[0].attempt,
    )
    this.active.add(channel)
  }
  pause() {
    if (this.stopped) return
    this.status = '已暂停'
    for (const channel of this.active) channel.control('pause')
  }
  resume() {
    if (this.stopped) return
    this.status = '翻译中'
    this.ordered = null
    this.checkDeferred()
    for (const channel of this.active) channel.control('resume')
    this.dispatch()
  }
  mode(mode) {
    this.prefs.mode = mode
    for (const item of this.records.values()) if (item.task.result) this.paint(item, item.task.result)
  }
  cancel(status = '已取消') {
    this.stopped = true
    this.status = status
    this.observer?.disconnect()
    clearTimeout(this.timer)
    clearTimeout(this.visibilityTimer)
    clearTimeout(this.visibilitySoon)
    this.deferred.clear()
    this.dirty.clear()
    this.events.abort()
    this.ordered = null
    for (const channel of this.active) channel.close()
    this.active.clear()
    this.retries.clear()
    for (const task of this.tasks.values()) if (task.frame) cancelAnimationFrame(task.frame)
    for (const item of this.records.values()) if (!item.task.result) undo(item)
  }
  restore() {
    this.cancel()
    for (const item of this.records.values()) undo(item)
    this.records.clear()
    this.tasks.clear()
  }
}
