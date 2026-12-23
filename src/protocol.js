export const maxRetries = 2
const markers = /⟦(?:P|S)\d+⟧/gu
const protectRE =
  /⟦[^⟧]*⟧|\$\$[\s\S]+?\$\$|\$[^$\n]+\$|\\\([\s\S]*?\\\)|\\\[[\s\S]*?\\\]|\\begin\{([^}]+)\}[\s\S]*?\\end\{\1\}|\\[a-zA-Z]+(?:\{[^{}]*\})*|[\x60][^\x60]+[\x60]|(?:https?:\/\/|www\.)\S+|(?:^|\s)(?:npm|pnpm|yarn|npx|git|pip3?|python3?|curl|sudo|docker|node|cargo|go run|kubectl|cd|ssh|chmod|mkdir|rm|brew|apt|bash|echo|ls|cat(?=\s+[-./\w]+\.\w+))\s+[^,，。;；\n!?]+|--[\w-]+|\$\{?\w+\}?|\b(?:\w+_\w+|[a-z]+[A-Z]\w*|(?:PATH|HOME|SHELL|LANG|PWD|USERPROFILE|APPDATA|[A-Z]+\d+[A-Z0-9]*)|[a-zA-Z_]\w*\([^()]*\)|[a-zA-Z]\w*(?:\.\w+)+|[A-Za-z]\w*\s*=\s*[\w.+*/^()-]+)\b/gu
export function encode(parts) {
  const tokens = []
  const text = parts
    .map(({ value, fixed }, i) => {
      const keep = (t) => '⟦P' + (tokens.push(t) - 1) + '⟧'
      return (i ? '⟦S' + i + '⟧' : '') + (fixed ? keep(value) : value.replace(protectRE, keep))
    })
    .join('')
  return { text, tokens }
}
export const readable = (text) => /\p{L}/u.test(text.replace(markers, ''))
// Only allow punctuation equivalents in spans without words. Never normalize identifiers or numbers.
const equivalents = {
  '。': '.',
  '，': ',',
  '：': ':',
  '；': ';',
  '！': '!',
  '？': '?',
  '（': '(',
  '）': ')',
  '“': '"',
  '”': '"',
  '‘': "'",
  '’': "'",
}
const punctuation = (s) =>
  s
    .replace(/[。，：；！？（）“”‘’]/gu, (c) => equivalents[c])
    .replace(/\s+/gu, ' ')
    .trim()
function problem(text, out) {
  if (
    typeof out !== 'string' ||
    !out.trim() ||
    out.length > text.length * 12 + 300 ||
    out.includes('\0')
  )
    return '内容异常'
  if (
    (text.match(markers) || []).join() !== (out.match(markers) || []).join() ||
    /[⟦⟧]/u.test(out.replace(markers, ''))
  )
    return '标记异常'
  const a = text.split(/⟦S\d+⟧/u),
    b = out.split(/⟦S\d+⟧/u)
  for (const [i, part] of a.entries()) {
    if (readable(part)) {
      if (!/[\p{L}\p{N}]/u.test(b[i].replace(markers, ''))) return '内容缺失'
    } else if (punctuation(part) !== punctuation(b[i])) return '非文本内容改变'
  }
}
export function valid(text, out) {
  return !problem(text, out)
}
export function decode(item, out) {
  return out.split(/⟦S\d+⟧/u).map((s) => s.replace(/⟦P(\d+)⟧/gu, (_, n) => item.tokens[n]))
}

// Last attempt: translate only the words between markers and reconstruct the original layout locally.
export function splitProtected(item) {
  if (!item.text.includes('⟦')) return
  const parts = item.text.split(/(⟦[PS]\d+⟧)/u)
  const items = [],
    slots = new Map()
  for (let i = 0; i < parts.length; i += 2) {
    if (!readable(parts[i])) continue
    if (items.length === 8) return
    const id = 'i' + (items.length + 1)
    slots.set(id, i)
    items.push({ id, text: parts[i].trim() })
  }
  if (!items.length) return
  if (item.reference) items[0].reference = item.reference
  return {
    items,
    apply(id, text) {
      const i = slots.get(id)
      parts[i] = parts[i].match(/^\s*/u)[0] + text.trim() + parts[i].match(/\s*$/u)[0]
    },
    join: () => parts.join(''),
  }
}

export function lines(items, emit) {
  const pending = new Map(items.map((x) => [x.id, x]))
  let buffer = '',
    documentText = '',
    malformed = false
  const failures = new Map()
  function parse(line) {
    const row = line
      .trim()
      .replace(/^```(?:jsonl?|ndjson)?\s*/i, '')
      .replace(/```$/, '')
      .trim()
    if (!row || row === '[' || row === ']') return
    let obj
    try {
      obj = JSON.parse(row.replace(/,$/, ''))
    } catch {
      malformed = true
      return
    }
    for (const entry of Array.isArray(obj) ? obj : [obj]) {
      const item = pending.get(entry?.id)
      if (!item) continue
      const issue = problem(item.text, entry.text)
      if (issue) {
        failures.set(item.id, issue)
        continue
      }
      pending.delete(item.id)
      emit(item.id, entry.text, false)
    }
  }
  return {
    push(delta) {
      // Keep a bounded fallback for a single pretty-printed JSON array or object.
      if (documentText !== null)
        documentText = documentText.length + delta.length <= 300000 ? documentText + delta : null
      buffer += delta
      if (buffer.length > 300000) throw Error('size')
      const rows = buffer.split(/\r?\n/)
      buffer = rows.pop()
      for (const row of rows) parse(row)
      // Only preview the contents of a complete JSON string prefix without protected spans.
      const start = buffer.match(/^\s*\{\s*"id"\s*:\s*"(i\d+)"\s*,\s*"text"\s*:\s*"((?:[^"\\]|\\.)*)$/u)
      if (start && pending.has(start[1]) && !pending.get(start[1]).text.includes('⟦')) {
        let value
        try {
          value = JSON.parse('"' + start[2] + '"')
        } catch {
          return
        }
        if (value && !/[⟦⟧\uD800-\uDBFF]$/u.test(value) && !value.includes('⟦'))
          emit(start[1], value, true)
      }
    },
    end(interrupted = false) {
      if (!interrupted) {
        parse(buffer)
        if (malformed && pending.size && documentText && documentText.includes('\n')) parse(documentText)
      }
      const fallback = interrupted ? '连接中断' : malformed ? '格式异常' : '未返回'
      return Object.fromEntries([...pending.keys()].map((id) => [id, failures.get(id) ?? fallback]))
    },
  }
}
