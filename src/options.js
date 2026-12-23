import { models, languages, fonts, validate, defaults, maxConcurrency } from './settings.js'
import { supported } from './reasoning.js'
const $ = (id) => document.getElementById(id)
const message = (type, data = {}) => chrome.runtime.sendMessage({ type, ...data })
const feedback = (t) => ($('feedback').textContent = t)
let s,
  configured,
  unavailable = []
let revealed
function hideKey() {
  const current = revealed
  revealed = null
  current?.close()
}
chrome.tabs.onActivated.addListener(hideKey)
window.addEventListener('blur', hideKey)
window.addEventListener('pagehide', hideKey)
document.addEventListener('visibilitychange', () => {
  if (document.hidden) hideKey()
})
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') hideKey()
})
chrome.storage.local.onChanged.addListener(async (changes) => {
  if (!Object.keys(changes).some((k) => k.startsWith('credential:'))) return
  hideKey()
  if (!configured) return
  const data = await message('load')
  if (data.error) return feedback(data.error)
  configured = data.configured
  unavailable = data.unavailable
  syncKeyControls()
  services()
})
function syncKeyControls() {
  for (const name of Object.keys(models)) {
    const present = configured.includes(name)
    const broken = unavailable.includes(name)
    $(name + 'Key').placeholder = present
      ? '留空保留当前密钥'
      : broken
        ? '无法读取，请重新输入'
        : '输入 API Key'
    $(name + 'Clear').hidden = !(present || broken)
    for (const suffix of ['Configured', 'Reveal']) $(name + suffix).hidden = !present
  }
}
for (const btn of document.querySelectorAll('nav button'))
  btn.onclick = () => {
    hideKey()
    for (const b of document.querySelectorAll('nav button')) {
      $(b.dataset.tab).hidden = b !== btn
      b.setAttribute('aria-pressed', String(b === btn))
    }
    $('heading').textContent = btn.textContent.trim()
    feedback('')
    window.scrollTo(0, 0)
  }
document.addEventListener('input', () => feedback(''))
function options(select, values) {
  select.replaceChildren(...values.map((v) => new Option(v || '请选择', v)))
}
function services() {
  const current = $('service').value
  options($('service'), [
    '',
    ...Object.keys(models).filter((name) => configured.includes(name) || $(name + 'Key').value.trim()),
  ])
  $('service').value = [...$('service').options].some((o) => o.value === current) ? current : ''
}
const catalog = new Map()
const glyph = (kind) =>
  $('provider-icons')
    .content.querySelector('.' + kind)
    .cloneNode(true)
// Keep raw API identifiers in the value and tooltip; present known releases as readable names.
function modelLabel(name, id) {
  if (!models[name].includes(id)) return id
  return id
    .replace(/^gpt-/, 'GPT-')
    .replace(/^gemini-/, 'Gemini ')
    .replace(
      /-([a-z]+)/g,
      (_, word) =>
        ' ' + (word === 'mini' || word === 'nano' ? word : word[0].toUpperCase() + word.slice(1)),
    )
    .replace('Flash Lite', 'Flash-Lite')
}
function modelOptions(name, selected) {
  const select = $(name)
  select.replaceChildren(new Option('选择模型', ''))
  const known = new Set()
  function group(label, ids) {
    const g = document.createElement('optgroup')
    g.label = label
    for (const id of ids) {
      if (known.has(id)) continue
      known.add(id)
      const option = new Option(modelLabel(name, id), id)
      option.title = id
      g.append(option)
    }
    if (g.children.length) select.append(g)
  }
  if (catalog.has(name)) group('账户返回的文本模型', catalog.get(name))
  group(catalog.has(name) ? '其他内置模型 · 权限待确认' : '内置模型', models[name])
  if (selected && !known.has(selected)) group('原有选择', [selected])
  select.value = selected || ''
  select.title = select.value
  select.classList.toggle('empty', !select.value)
}
function renderEffort(name, selected = 'auto') {
  const model = $(name).value
  const select = $(name + 'Effort')
  const choices = supported(model)
  const label = (v) =>
    ({
      none: 'None',
      minimal: 'Minimal',
      low: 'Low',
      medium: 'Medium',
      high: 'High',
      xhigh: 'XHigh',
      max: 'Max',
    })[v]
  const chinese = {
    none: '关闭',
    minimal: '极低',
    low: '低',
    medium: '中',
    high: '高',
    xhigh: '极高',
    max: '最高',
  }
  select.disabled = !choices.length
  if (!choices.length) {
    const hint = !model ? '请先选择模型' : model.startsWith('gpt-4') ? '无需推理' : '模型默认'
    select.replaceChildren(new Option(hint, 'auto'))
    return
  }
  select.replaceChildren(
    new Option('自动（' + label(choices[0]) + '）', 'auto'),
    ...choices.map((v) => {
      const item = new Option(chinese[v], v)
      item.dataset.detail = label(v)
      item.title = label(v)
      return item
    }),
    new Option('模型默认', 'default'),
  )
  select.value = selected
}
// The saved value never enters the editable key field or the settings object.
function keyViewer(name, field) {
  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'quiet reveal'
  button.hidden = true
  button.id = name + 'Reveal'
  const caption = document.createElement('span')
  button.append(glyph('eye'), caption)
  field.append(button)
  const box = document.createElement('div')
  box.hidden = true
  box.id = name + 'Saved'
  box.className = 'saved-key'
  box.translate = false
  const label = document.createElement('span')
  label.textContent = '已保存的 ' + name + ' 密钥'
  const value = document.createElement('code')
  value.dir = 'ltr'
  box.append(label, value)
  button.setAttribute('aria-controls', box.id)
  function show(visible) {
    caption.textContent = visible ? '隐藏' : '查看'
    button.title = caption.textContent + label.textContent
    button.setAttribute('aria-label', button.title)
    button.setAttribute('aria-expanded', String(visible))
    box.hidden = !visible
    if (!visible) value.textContent = ''
  }
  show(false)
  button.onclick = async () => {
    const same = revealed?.button === button
    hideKey()
    if (same) return
    const current = { button, close: () => show(false) }
    revealed = current
    const result = await message('revealKey', { service: name }).catch(() => null)
    if (revealed !== current) return
    if (!result?.key || document.hidden || !document.hasFocus()) {
      hideKey()
      if (!result?.key) feedback('没有可查看的本地密钥，请重新配置。')
      return
    }
    value.textContent = result.key
    show(true)
  }
  return box
}
function provider(name) {
  const panel = document.createElement('div')
  panel.className = 'provider'
  const title = document.createElement('h3')
  const state = document.createElement('span')
  state.className = 'configured'
  state.id = name + 'Configured'
  state.textContent = '已配置'
  state.hidden = true
  title.append(glyph(name.toLowerCase()), name, state)
  const tools = document.createElement('div')
  tools.className = 'model-tools'
  const status = document.createElement('span')
  status.setAttribute('role', 'status')
  status.id = name + 'Status'
  const refresh = document.createElement('button')
  refresh.id = name + 'Refresh'
  refresh.className = 'quiet'
  refresh.append(glyph('refresh'), '获取模型')
  refresh.title = '使用本次输入或已保存的密钥查询 ' + name + ' 的模型目录'
  const header = document.createElement('div')
  header.className = 'row'
  const pair = document.createElement('div')
  pair.className = 'pair provider-fields'
  const label = document.createElement('label')
  label.textContent = 'API 密钥'
  const input = document.createElement('input')
  input.type = 'password'
  input.autocomplete = 'off'
  input.spellcheck = false
  input.id = name + 'Key'
  let revision = 0
  function invalidate() {
    revision++
    catalog.delete(name)
    status.textContent = ''
    refresh.disabled = false
    modelOptions(name, $(name).value)
  }
  input.oninput = () => {
    hideKey()
    invalidate()
    services()
  }
  label.append(input)
  const field = document.createElement('div')
  field.className = 'key-field'
  field.append(label)
  const viewer = keyViewer(name, field)
  const model = document.createElement('label')
  model.textContent = '模型'
  const select = document.createElement('select')
  select.setAttribute('aria-label', name + ' 模型')
  select.id = name
  model.append(select)
  const strength = document.createElement('label')
  strength.textContent = '推理强度'
  const effort = document.createElement('select')
  effort.id = name + 'Effort'
  effort.setAttribute('aria-label', name + ' 推理强度')
  strength.append(effort)
  select.onchange = () => {
    select.title = select.value
    select.classList.toggle('empty', !select.value)
    renderEffort(name)
  }
  pair.append(field, model, strength)
  const clear = document.createElement('button')
  clear.className = 'quiet'
  clear.id = name + 'Clear'
  clear.textContent = '清除密钥'
  clear.onclick = async () => {
    hideKey()
    const result = await message('clearKey', { service: name })
    if (result.error) return feedback(result.error)
    input.value = ''
    invalidate()
    configured = configured.filter((n) => n !== name)
    unavailable = unavailable.filter((n) => n !== name)
    syncKeyControls()
    services()
    feedback('已清除此服务的本地密钥')
  }
  refresh.onclick = async () => {
    const current = ++revision
    refresh.disabled = true
    status.textContent = '正在获取…'
    try {
      const result = await message('listModels', { service: name, key: input.value.trim() })
      if (current !== revision) return
      if (result.error) {
        status.textContent = result.error
        return
      }
      catalog.set(name, result.ids)
      modelOptions(name, select.value)
      status.textContent = '账户返回 ' + result.ids.length + ' 个候选模型'
    } catch {
      if (current === revision) status.textContent = '获取失败，请重试。'
    } finally {
      if (current === revision) refresh.disabled = false
    }
  }
  tools.append(clear, refresh)
  header.append(title, tools)
  panel.append(header, pair, viewer, status)
  $('providers').append(panel)
  modelOptions(name, '')
  renderEffort(name)
}
for (const name of Object.keys(models)) provider(name)
options($('target'), languages)
const fields = ['service', 'target', 'mode', 'scope', 'days', 'context', ...Object.keys(models)]
const fontNames = ['跟随网页', '无衬线体', '衬线体', '系统字体', '等宽字体', '微软雅黑', '宋体', 'Arial']
const weightNames = ['细体', '常规', '中等', '半粗', '粗体']
const labels = {
  font: '字体',
  size: '字号',
  weight: '字重',
  color: '文字颜色',
  gap: '原译文间距',
  space: '段落间距',
  bg: '背景颜色',
  border: '显示边框',
  line: '显示分隔线',
  fade: '淡化原文',
  bottom: '距底部',
}
function styles(group) {
  const area = $(group)
  area.replaceChildren()
  const o = s[group]
  const order =
    group === 'style'
      ? ['font', 'weight', 'size', 'gap', 'space', 'color', 'bg', 'fade', 'border', 'line']
      : ['font', 'size', 'color', 'bg', 'bottom']
  for (const key of order) {
    const value = o[key]
    const label = document.createElement('label')
    label.dataset.field = key
    label.textContent = labels[key]
    const choices = key === 'font' ? fonts : key === 'weight' ? [300, 400, 500, 600, 700] : null
    const input = document.createElement(choices ? 'select' : 'input')
    if (choices)
      input.replaceChildren(
        ...choices.map(
          (v, i) => new Option(key === 'font' ? fontNames[i] : weightNames[i] + ' · ' + v, v),
        ),
      )
    else if (typeof value === 'boolean') {
      input.type = 'checkbox'
      input.checked = value
      label.className = 'toggle'
    } else if (typeof value === 'number') {
      input.type = 'number'
      const [min, max] =
        key === 'size' ? (group === 'style' ? [60, 220] : [12, 72]) : [0, key === 'bottom' ? 90 : 64]
      input.min = min
      input.max = max
    } else input.type = 'color'
    if (input.type !== 'checkbox') input.value = value || (key === 'bg' ? '#ffffff' : '#222222')
    input.id = group + '-' + key
    input.oninput = () => {
      o[key] =
        input.type === 'checkbox'
          ? input.checked
          : typeof value === 'number'
            ? Number(input.value)
            : input.value
      preview()
    }
    if (input.type === 'number') {
      const unit = document.createElement('span')
      unit.className = 'unit'
      unit.dataset.unit = (key === 'size' && group === 'style') || key === 'bottom' ? '%' : 'px'
      input.setAttribute('aria-label', labels[key] + '（' + unit.dataset.unit + '）')
      unit.append(input)
      label.append(unit)
    } else if (input.type === 'color') {
      const field = document.createElement('div')
      field.className = 'color-field'
      const row = document.createElement('span')
      row.className = 'color-row'
      const colorText = document.createElement('span')
      const sync = () => {
        colorText.textContent = o[key] ? o[key].toUpperCase() : '跟随网页'
        row.classList.toggle('inherited', !o[key])
      }
      input.addEventListener('input', sync)
      input.setAttribute('aria-label', labels[key])
      sync()
      row.append(input, colorText)
      label.append(row)
      field.append(label)
      if (group === 'style') {
        const reset = document.createElement('button')
        reset.className = 'quiet reset'
        reset.textContent = '重置'
        reset.setAttribute('aria-label', '重置' + labels[key])
        reset.onclick = () => {
          o[key] = ''
          input.value = key === 'bg' ? '#ffffff' : '#222222'
          feedback('')
          sync()
          preview()
        }
        field.append(reset)
      }
      area.append(field)
      continue
    } else label.append(input)
    area.append(label)
  }
}
function preview() {
  const a = s.style,
    b = s.caption
  for (const suffix of ['', '2']) {
    $('source' + suffix).style.opacity = a.fade ? '.55' : '1'
    Object.assign($('sample' + suffix).style, {
      fontFamily: a.font,
      fontSize: a.size + '%',
      fontWeight: a.weight,
      color: a.color,
      margin: a.gap + 'px 0 ' + a.space + 'px',
      background: a.bg,
      border: a.border ? '1px solid' : 'none',
      borderTop: a.line || a.border ? '1px solid' : 'none',
    })
  }
  Object.assign($('cue').style, {
    fontFamily: b.font,
    fontSize: b.size + 'px',
    bottom: b.bottom + '%',
    background: b.bg,
    color: b.color,
  })
}
function prompt() {
  const p = s.prompts[s.prompt]
  $('prompt').replaceChildren(...s.prompts.map((p, i) => new Option(p.name, i)))
  $('prompt').value = s.prompt
  $('text').value = p.text
  $('name').value = p.name
}
$('prompt').onchange = () => {
  s.prompt = Number($('prompt').value)
  prompt()
}
for (const k of ['name', 'text'])
  $(k).oninput = () => {
    s.prompts[s.prompt][k] = $(k).value
    if (k === 'name') $('prompt').selectedOptions[0].text = $(k).value
  }
$('copy').onclick = () => {
  if (s.prompts.length >= 30) return feedback('最多保存 30 个模板')
  s.prompts.push({ ...s.prompts[s.prompt], name: '新模板' })
  s.prompt = s.prompts.length - 1
  prompt()
  $('name').select()
}
for (let n = 1; n <= maxConcurrency; n++) {
  $('concurrency').add(new Option(n + ' 批' + (n === defaults.concurrency ? '（默认）' : ''), String(n)))
}
function showConcurrency() {
  const adaptive = $('adaptive').checked
  $('rateLabel').textContent = adaptive ? '每页起始并发' : '每页固定并发'
  $('adaptiveHint').textContent = adaptive
    ? '响应稳定时逐步增加到最多 ' + maxConcurrency + ' 批，变慢或限流时降低。'
    : '保持所选批次上限，遇到限流仍会等待后重试。'
}
$('adaptive').onchange = showConcurrency
async function load() {
  const data = await message('load')
  if (data.error) return feedback(data.error)
  s = data.s
  configured = data.configured
  unavailable = data.unavailable
  if (unavailable.length) feedback(unavailable.join('、') + ' 本地密钥无法读取，请重新输入或清除。')
  syncKeyControls()
  for (const name of Object.keys(models)) {
    $(name + 'Key').value = ''
    modelOptions(name, s[name])
    renderEffort(name, s.effort[name])
  }
  $('concurrency').value = s.concurrency
  $('adaptive').checked = s.adaptive
  showConcurrency()
  services()
  for (const k of fields) $(k)[k === 'context' ? 'checked' : 'value'] = s[k]
  if (!$('service').value) $('service').value = ''
  styles('style')
  styles('caption')
  preview()
  prompt()
}
async function save(data) {
  const r = await message('save', data)
  if (r.error) return feedback(r.error)
  await load()
  feedback(data.importing ? '配置已导入，请确认当前服务和密钥。' : '设置已保存')
}
$('save').onclick = async () => {
  hideKey()
  s.concurrency = Number($('concurrency').value)
  s.adaptive = $('adaptive').checked
  for (const name of Object.keys(models)) s.effort[name] = $(name + 'Effort').value
  for (const k of fields)
    s[k] = k === 'days' ? $('days').valueAsNumber : k === 'context' ? $(k).checked : $(k).value
  try {
    const keys = Object.fromEntries(Object.keys(models).map((n) => [n, $(n + 'Key').value.trim()]))
    if (!s.service && Object.values(keys).some(Boolean)) return feedback('请选择当前服务和模型')
    await save({ s: validate(s), keys })
  } catch {
    feedback('请检查模型、提示词和数值范围。')
  }
}
$('clear').onclick = async () => {
  await message('clearCache')
  feedback('译文缓存已清空')
}
$('export').onclick = async () => {
  const clean = validate((await message('load')).s)
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([JSON.stringify(clean, null, 2)], { type: 'application/json' }))
  a.download = 'Interline.json'
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}
$('import').onclick = () => $('file').click()
$('file').onchange = async () => {
  const file = $('file').files[0]
  if (!file) return
  try {
    if (file.size > 500000) throw Error()
    await save({ s: validate(JSON.parse(await file.text())), importing: true })
  } catch {
    feedback('配置无效，原设置未变。')
  }
  $('file').value = ''
}
load()
