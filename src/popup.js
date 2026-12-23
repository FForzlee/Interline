import { languages } from './settings.js'
const $ = (id) => document.getElementById(id)
let id,
  s,
  state,
  mode,
  scope,
  busy = false
const send = (action, opts = {}) => chrome.runtime.sendMessage({ type: 'command', id, action, ...opts })
function notice(t) {
  $('notice').hidden = !t
  $('notice').textContent = t || ''
}
function segment(name, value) {
  for (const b of $(name).children) b.setAttribute('aria-pressed', String(value === b.dataset.value))
}
async function refresh(initial = false) {
  const data = await send('status')
  if (data.error) {
    notice(data.error)
    return
  }
  s = data.s
  state = data.state || {}
  $('controls').hidden = !data.configured || data.restricted
  $('guide').hidden = data.configured
  notice(data.restricted ? '此页受 Chrome 限制，请打开普通网页。' : state.error)
  if (!data.configured || data.restricted) return
  if (initial) {
    mode = state.mode || s.mode
    scope = state.scope || s.scope
    const { configured } = await chrome.runtime.sendMessage({ type: 'load' })
    for (const name of configured) if (s[name]) $('service').add(new Option(name, name))
    for (const lang of languages) $('target').add(new Option(lang, lang))
    segment('scope', scope)
    segment('mode', mode)
  }
  $('service').value = s.service
  $('service').title = s[s.service]
  $('target').value = s.target
  $('selection').checked = !!state.selection
  $('caption').checked = !!state.caption
  $('video').hidden = !data.video
  $('captionState').hidden = !state.caption
  $('captionState').textContent = state.caption || ''
  $('progress').hidden = !state.status
  $('restore').hidden = !state.status && !state.selection && !state.caption
  $('page').hidden =
    !!state.status && !['已中断', '已取消', '未启动'].includes(state.status) && scope === state.scope
  $('state').textContent = state.status || ''
  $('count').textContent = state.done + ' / ' + state.total + ' 段'
  const bar = document.querySelector('progress')
  bar.max = state.total || 1
  bar.value = state.done || 0
  $('throughput').hidden = !state.concurrency || !state.status?.startsWith('翻译中')
  $('throughput').textContent =
    (state.adaptive ? '自适应' : '固定并发') +
    ' · 当前 ' +
    (state.running ?? 0) +
    ' 批，上限 ' +
    state.concurrency +
    ' 批'
  $('pause').textContent = state.status === '已暂停' ? '继续' : '暂停'
  $('pause').parentElement.hidden = ['已中断', '已取消', '未启动'].includes(state.status)
}
async function act(action) {
  busy = true
  try {
    const result = await send(action, { mode, scope })
    await refresh()
    if (result.error) notice(result.error)
  } finally {
    busy = false
  }
}
$('setup').onclick = $('settings').onclick = () => chrome.runtime.openOptionsPage()
for (const name of ['page', 'restore', 'pause', 'cancel'])
  $(name).onclick = () => act(name === 'pause' && state.status === '已暂停' ? 'resume' : name)
for (const name of ['selection', 'caption'])
  $(name).onchange = () => act($(name).checked ? name : 'un' + name)
for (const name of ['target', 'service'])
  $(name).onchange = async () => {
    const latest = await chrome.runtime.sendMessage({ type: 'load' })
    const result = await chrome.runtime.sendMessage({
      type: 'save',
      s: { ...latest.s, [name]: $(name).value },
    })
    await refresh()
    if (result.error) notice(result.error)
  }
for (const name of ['scope', 'mode'])
  for (const b of $(name).children)
    b.onclick = () => {
      const v = b.dataset.value
      segment(name, v)
      if (name === 'scope') {
        scope = v
        refresh()
      } else {
        mode = v
        act('mode')
      }
    }
async function init() {
  id = (await chrome.tabs.query({ active: true, currentWindow: true }))[0]?.id
  await refresh(true)
  setInterval(() => {
    if (!busy && state && (state.status || state.caption)) refresh()
  }, 600)
}
init().catch(() => notice('无法读取当前页面，请重新打开弹窗。'))
