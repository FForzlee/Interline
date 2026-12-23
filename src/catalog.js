import { textModel } from './settings.js'

export async function listModels(service, key) {
  const open = service === 'OpenAI'
  if (!open && service !== 'Gemini') return { error: '服务无效。' }
  if (typeof key !== 'string' || !/^[!-~]{4,512}$/.test(key))
    return { error: '请先输入有效的 API 密钥。' }
  const headers = open ? { Authorization: 'Bearer ' + key } : { 'x-goog-api-key': key }
  const signal = AbortSignal.timeout(15000)
  const ids = new Set()
  const seen = new Set()
  let token = ''
  try {
    do {
      const url = new URL(
        open
          ? 'https://api.openai.com/v1/models'
          : 'https://generativelanguage.googleapis.com/v1beta/models',
      )
      if (!open) {
        url.searchParams.set('pageSize', '1000')
        if (token) url.searchParams.set('pageToken', token)
      }
      const response = await fetch(url.href, {
        method: 'GET',
        headers,
        signal,
        credentials: 'omit',
        redirect: 'error',
        cache: 'no-store',
        referrerPolicy: 'no-referrer',
      })
      if (!response.ok) {
        if ([401, 403].includes(response.status)) return { error: '请检查密钥和模型列表读取权限。' }
        return { error: '暂时无法读取模型列表，请稍后重试。' }
      }
      const data = await response.json()
      for (const entry of (open ? data.data : data.models) ?? []) {
        if (!open && !entry?.supportedGenerationMethods?.includes('generateContent')) continue
        const id = open ? entry?.id : entry?.name?.replace(/^models\//, '')
        if (textModel(service, id) && !id.includes(key)) ids.add(id)
      }
      token = open ? '' : data.nextPageToken
      if (
        token &&
        (typeof token !== 'string' ||
          token.length > 4096 ||
          token.includes(key) ||
          seen.has(token) ||
          seen.size >= 10)
      )
        return { error: '目录分页异常，请稍后重试。' }
      seen.add(token)
    } while (token)
    if (!ids.size) return { error: '未找到匹配的文本模型，仍可使用内置选项。' }
    return { ids: [...ids].sort((a, b) => b.localeCompare(a, 'en', { numeric: true })) }
  } catch {
    return { error: '无法获取模型，请检查网络后重试。' }
  }
}
