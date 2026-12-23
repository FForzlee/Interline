// Only send parameters for models with known capabilities. Dated snapshots inherit the family.
const basic = ['low', 'medium', 'high']
const extended = [...basic, 'xhigh']
const full = [...extended, 'max']
const minimal = ['minimal', ...basic]
const levels = new Map()
function register(ids, choices) {
  for (const id of ids.split(' ')) levels.set(id, choices)
}
register('gpt-6.3-astra gpt-6.2-astra gpt-6.2-sol', full)
register('gpt-6.1-terra gpt-6-luna', ['none', ...full])
register('gpt-5.5 gpt-5.4 gpt-5.4-mini gpt-5.4-nano gpt-5.2', ['none', ...extended])
register('gpt-5.1', ['none', ...basic])
register('gpt-5 gpt-5-mini gpt-5-nano', minimal)
register('o3 o3-mini o4-mini', basic)
register('gemini-4-carbon gemini-3.8-flash gemini-3.1-pro-preview', basic)
register('gemini-4-neon gemini-4-hydrogen', extended)
register('gemini-helium', ['minimal', ...extended])
register('gemini-3.6-flash gemini-3.5-flash-lite gemini-3.1-flash-lite gemini-3-flash-preview', minimal)
register('gemini-3-pro-preview', ['low', 'high'])

export function supported(model) {
  return levels.get(model?.replace(/-\d{4}-\d{2}-\d{2}$/, '')) ?? []
}

export function effort(s) {
  const choices = supported(s[s.service])
  const selected = s.effort?.[s.service]
  if (!choices.length || selected === 'default') return null
  return choices.includes(selected) ? selected : choices[0]
}

export function reasoningOptions(s) {
  const level = effort(s)
  if (!level) return {}
  return s.service === 'OpenAI'
    ? { reasoning: { effort: level } }
    : { generationConfig: { thinkingConfig: { thinkingLevel: level.toUpperCase() } } }
}
