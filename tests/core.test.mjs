import { test } from 'node:test'
import { PageWindow } from '../src/concurrency.js'
import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import { unzipSync } from 'fflate'
import { request, translate, sleep } from '../src/api.js'
import { encode, decode, lines, valid, readable } from '../src/protocol.js'
import { defaults, validate, videoPage, models, textModel } from '../src/settings.js'
import { listModels } from '../src/catalog.js'
import { cacheId, fresh } from '../src/cache.js'

const s = { ...defaults, service: 'OpenAI', OpenAI: 'gpt-4.1-mini', Gemini: 'gemini-3.1-flash-lite' }
const items = [
  { id: 'i1', text: 'Visit Ian' },
  { id: 'i2', text: 'See Jiwoo', reference: 'Hearts2Hearts' },
]
const signal = new AbortController().signal
const creds = 'session-test-only'
const stream = (events, chunkSize = 1) => {
  const bytes = new TextEncoder().encode(
    events.map((e) => 'data: ' + JSON.stringify(e) + '\r\n\r\n').join(''),
  )
  return new Response(
    new ReadableStream({
      start(c) {
        for (let i = 0; i < bytes.length; i += chunkSize) c.enqueue(bytes.slice(i, i + chunkSize))
        c.close()
      },
    }),
  )
}
const delta = (delta) => ({ type: 'response.output_text.delta', delta })
const final = { type: 'response.completed' }
const a = '{"id":"i1","text":"拜访 Ian"}'
const b = '{"id":"i2","text":"看 Jiwoo"}'
function mock(t, fn) {
  t.mock.method(globalThis, 'fetch', fn)
}
test('official hosts, headers and isolated prompts', () => {
  for (const service of ['OpenAI', 'Gemini']) {
    const [url, opts] = request({ ...s, service }, creds, items)
    assert.ok(!(url + opts.body).includes(creds))
    assert.equal(opts.credentials, 'omit')
    assert.equal(opts.redirect, 'error')
    const body = JSON.parse(opts.body)
    if (service === 'OpenAI') {
      assert.equal(url, 'https://api.openai.com/v1/responses')
      assert.equal(opts.headers.Authorization, 'Bearer ' + creds)
      assert.equal(body.store, false)
      assert.equal(body.stream, true)
      assert.deepEqual(JSON.parse(body.input), items)
    } else {
      assert.ok(url.endsWith(s.Gemini + ':streamGenerateContent?alt=sse'))
      assert.equal(opts.headers['x-goog-api-key'], creds)
      assert.deepEqual(JSON.parse(body.contents[0].parts[0].text), items)
    }
    assert.ok(opts.body.includes('Hearts2Hearts'))
    assert.ok(opts.body.includes('reference 仅供参考'))
  }
  assert.match(defaults.prompts[3].text, /俚语/)
})
test('OpenAI incremental text, UTF-8 split every byte, reversed order and extra id', async (t) => {
  mock(t, async () =>
    stream([delta('{"id":"i3","text":"XX"}\n' + b + '\n' + a.slice(0, -6)), delta(a.slice(-6)), final]),
  )
  const results = []
  assert.deepEqual((await translate(s, creds, items, (...v) => results.push(v), signal)).issues, {})
  assert.deepEqual(
    results.filter((v) => !v[2]),
    [
      ['i2', '看 Jiwoo', false],
      ['i1', '拜访 Ian', false],
    ],
  )
  assert.ok(results.some((v) => v[2] && v[1] === '拜访'))
})
test('Gemini ignores thought tokens and accepts STOP', async (t) => {
  mock(t, async () =>
    stream([
      {
        candidates: [
          {
            content: { parts: [{ thought: true, text: 'do not emit' }, { text: a + '\n' + b }] },
            finishReason: 'STOP',
          },
        ],
      },
    ]),
  )
  const results = []
  assert.deepEqual(
    (await translate({ ...s, service: 'Gemini' }, creds, items, (...v) => results.push(v), signal))
      .issues,
    {},
  )
  assert.deepEqual(
    results.map((v) => v[1]),
    ['拜访 Ian', '看 Jiwoo'],
  )
})
test('interrupted stream keeps completed lines, no replay, no protocol preview', async (t) => {
  let calls = 0
  mock(t, async () => {
    calls++
    return stream([delta(a + '\n{"id":"i2","te')])
  })
  const results = []
  const result = await translate(s, creds, items, (...v) => results.push(v), signal)
  assert.deepEqual(result.issues, { i2: '连接中断' })
  assert.equal(result.interrupted, true)
  assert.deepEqual(results, [['i1', '拜访 Ian', false]])
  assert.equal(calls, 1)
})
test('IDs are unique and missing lines are reported', () => {
  const out = []
  const parser = lines(items, (...v) => out.push(v))
  parser.push(a + '\n' + a + '\nmalformed\n')
  assert.deepEqual(parser.end(), { i2: '格式异常' })
  assert.deepEqual(out, [['i1', '拜访 Ian', false]])
})
test('code, variables, delimiters, commands, marker loss and order', () => {
  const parts = [
    { value: 'Read $x^2$ and \\(y\\) then user_id and myVar. ' },
    { value: 'echo hello', fixed: true },
    { value: ' Run npm install react' },
  ]
  const item = encode(parts)
  assert.doesNotMatch(item.text, /x\^|user_id|myVar|echo|npm install/)
  assert.deepEqual(
    decode(item, item.text),
    parts.map((p) => p.value),
  )
  assert.ok(valid(item.text, item.text))
  assert.ok(!valid(item.text, item.text.replace('⟦P1⟧', '')))
  assert.ok(!valid(item.text, item.text.replace('⟦P1⟧', '⟦P2⟧')))
  assert.ok(!valid(item.text, item.text.replace('⟦S1⟧', '')))
  assert.ok(!readable(encode([{ value: '$$x=1$$' }]).text))
  assert.ok(readable('Hi'))
  assert.ok(readable(encode([{ value: 'READ MORE' }]).text))
  assert.ok(readable(encode([{ value: 'The cat is sleeping' }]).text))
  assert.ok(!readable(encode([{ value: 'API_KEY' }]).text))
})
test('recover fenced JSON, arrays and extra commas only by matching id', () => {
  for (const data of [
    JSON.stringify([JSON.parse(b), JSON.parse(a)], null, 2),
    '```json\n[' + b + ',' + a + ']\n```',
    '[\n' + b + ',\n' + a + ',\n]',
    '```jsonl' + b + '\n' + a + '```',
  ]) {
    const out = []
    const parser = lines(items, (id, text, partial) => {
      if (!partial) out.push(id)
    })
    parser.push(data)
    assert.deepEqual(parser.end(), {})
    assert.deepEqual(out, ['i2', 'i1'])
  }
  const parser = lines(items, () => assert.fail())
  parser.push('[{"id":"i3","text":"wrong"},{"text":"missing id"}]')
  assert.deepEqual(parser.end(), { i1: '未返回', i2: '未返回' })
})
test('equivalent punctuation and spaces are safe, damaged spans rejected', () => {
  assert.ok(valid('Hello⟦S1⟧.', '你好⟦S1⟧ 。'))
  assert.ok(valid('Hello⟦S1⟧(1)  !', '你好⟦S1⟧（1） ！'))
  assert.ok(!valid('Hello⟦S1⟧(1)', '你好⟦S1⟧（2）'))
  assert.ok(!valid('Hello ⟦P0⟧', '⟦P0⟧。'))
  assert.ok(!valid('Hello⟦S1⟧world', '你好⟦S1⟧'))
  const parser = lines([{ id: 'i1', text: 'Hello ⟦P0⟧' }, items[1]], () => assert.fail())
  parser.push(a)
  assert.deepEqual(parser.end(), { i1: '标记异常', i2: '未返回' })
})
test('last attempt rebuilds protected spans locally and requires every sub-id', async (t) => {
  const rich = { id: 'i80', text: 'Run ⟦S1⟧⟦P0⟧⟦S2⟧ and retry.' }
  let omit = false
  mock(t, async (url, opts) => {
    const body = JSON.parse(opts.body)
    assert.match(body.instructions, /补译/)
    assert.deepEqual(
      JSON.parse(body.input).map((x) => x.text),
      ['Run', 'and retry.'],
    )
    return stream([delta(omit ? a : b + '\n' + a), final])
  })
  const out = []
  const run = () =>
    translate(s, creds, [rich], (...v) => out.push(v), signal, undefined, undefined, undefined, 2)
  assert.deepEqual((await run()).issues, {})
  assert.deepEqual(out, [['i80', '拜访 Ian ⟦S1⟧⟦P0⟧⟦S2⟧ 看 Jiwoo', false]])
  omit = true
  assert.deepEqual((await run()).issues, { i80: '未返回' })
  assert.equal(out.length, 1)
})
test('network and content retries share one budget', async (t) => {
  let calls = 0
  mock(t, async () => {
    calls++
    return new Response('{}', { status: 503 })
  })
  const result = await translate(
    s,
    creds,
    [items[0]],
    () => {},
    signal,
    undefined,
    async () => {},
    undefined,
    1,
  )
  assert.deepEqual(result.issues, { i1: '服务繁忙' })
  assert.equal(result.attempt, 2)
  assert.equal(calls, 2)
})
test('retry network, 429 Retry-After, hard limit and no fallback', async (t) => {
  let calls = 0
  const waits = []
  mock(t, async (url) => {
    assert.ok(url.includes('api.openai.com'))
    if (++calls === 1) throw TypeError()
    return new Response('{}', { status: calls === 2 ? 429 : 503, headers: { 'Retry-After': '4' } })
  })
  assert.match(
    (
      await translate(
        s,
        creds,
        items,
        () => {},
        signal,
        undefined,
        async (ms) => waits.push(ms),
      )
    ).error,
    /繁忙/,
  )
  assert.equal(calls, 3)
  assert.equal(waits.length, 2)
  assert.equal(waits[1], 4000)
})
test('no retries for parameters, unauthorized or depleted quota', async (t) => {
  let calls = 0,
    status
  mock(t, async () => {
    calls++
    return Response.json(
      { error: { code: status === 429 ? 'insufficient_quota' : 'invalid' } },
      { status },
    )
  })
  for (status of [400, 401, 403, 429])
    assert.ok((await translate(s, creds, items, () => {}, signal)).error)
  assert.equal(calls, 4)
})
test('abort cancels exponential wait immediately', async (t) => {
  const ctrl = new AbortController()
  let calls = 0
  mock(t, async () => {
    calls++
    throw TypeError()
  })
  const result = translate(
    s,
    creds,
    items,
    () => {},
    ctrl.signal,
    undefined,
    (ms, sig) => {
      const pending = sleep(ms, sig)
      ctrl.abort()
      return pending
    },
  )
  await assert.rejects(result, { name: 'AbortError' })
  assert.equal(calls, 1)
})
test('cache keys and TTL', async () => {
  const item = items[1],
    key = await cacheId(s, item)
  for (const change of [
    { target: 'English' },
    { service: 'Gemini' },
    { OpenAI: 'gpt-4.1' },
    { prompt: 1 },
    { prompts: [{ name: '通用', text: 'New' }] },
  ])
    assert.notEqual(await cacheId({ ...s, ...change }, item), key)
  assert.notEqual(await cacheId(s, { ...item, reference: 'changed' }), key)
  assert.notEqual(await cacheId(s, { ...item, text: 'changed' }), key)
  assert.equal(await cacheId(s, { ...item, id: 'i3' }), key)
  assert.ok(fresh({ time: Date.now() }, 7))
  assert.ok(!fresh({ time: Date.now() }, 0))
  assert.ok(!fresh({ time: Date.now() - 86400001 }, 1))
})
test('preferences strict allowlist and YouTube boundary', () => {
  assert.deepEqual(validate(s), s)
  for (const change of [
    { version: 4 },
    { style: { ...s.style, weight: 800 } },
    { days: -1 },
    { days: '5' },
    { key: creds },
    { apiKey: creds },
    { Gemini: '../wrong' },
    { prompts: [{ name: 'x', text: 'https://evil.example' }] },
    { caption: { ...s.caption, bg: 'url(x)' } },
    { service: 'other' },
  ])
    assert.throws(() => validate({ ...s, ...change }))
  assert.ok(videoPage('https://www.youtube.com/watch?v=x'))
  assert.ok(!videoPage('https://www.youtube.com.example/watch?v=x'))
})
test('all bundled text models and saved catalog IDs round-trip safely', () => {
  for (const [service, ids] of Object.entries(models)) {
    for (const id of ids) {
      const settings = validate({ ...s, service, [service]: id })
      const [url, options] = request(settings, creds, items)
      if (service === 'OpenAI') assert.equal(JSON.parse(options.body).model, id)
      else assert.ok(url.includes('/' + id + ':streamGenerateContent'))
    }
  }
  assert.ok(textModel('OpenAI', 'gpt-4o-mini'))
  for (const id of [
    'gpt-5-mini/../../',
    'gemini-4-neon:streamGenerateContent',
    'gpt-4o-audio-preview',
    'gemini-3.8-flash-tts',
    'gemini-4-live',
    'gpt-5-mini?key=foo',
    'gpt-5..abc',
    'gpt-4o-realtime-preview',
  ]) {
    assert.ok(!textModel('OpenAI', id) && !textModel('Gemini', id))
  }
})
test('manual model listing uses official header auth, filters modalities and paginates', async (t) => {
  const calls = []
  mock(t, async (url, init) => {
    assert.equal(init.method, 'GET')
    assert.equal(init.body, undefined)
    assert.equal(init.redirect, 'error')
    assert.ok(!url.includes(creds))
    calls.push(url)
    if (url === 'https://api.openai.com/v1/models') {
      assert.equal(init.headers.Authorization, 'Bearer ' + creds)
      return Response.json({
        data: [{ id: 'gpt-5-mini' }, { id: 'gpt-5-mini' }, { id: 'whisper-1' }, { id: 'gpt-image-1' }],
      })
    }
    assert.equal(init.headers['x-goog-api-key'], creds)
    assert.ok(url.startsWith('https://generativelanguage.googleapis.com/v1beta/models?'))
    const next = new URL(url).searchParams.get('pageToken')
    return Response.json({
      models: [
        { name: 'models/gemini-3.8-flash', supportedGenerationMethods: ['countTokens'] },
        {
          name: next ? 'models/gemini-3.6-flash' : 'models/gemini-3.5-flash-lite',
          supportedGenerationMethods: ['generateContent'],
        },
      ],
      nextPageToken: next ? undefined : 'next+page',
    })
  })
  assert.deepEqual((await listModels('OpenAI', creds)).ids, ['gpt-5-mini'])
  assert.deepEqual((await listModels('Gemini', creds)).ids, [
    'gemini-3.6-flash',
    'gemini-3.5-flash-lite',
  ])
  assert.equal(calls.length, 3)
})
test('catalog rejects missing credentials and suppresses upstream details', async (t) => {
  let n = 0
  mock(t, async () => {
    n++
    return new Response(creds, { status: 403 })
  })
  assert.ok((await listModels('Gemini', '')).error)
  assert.ok((await listModels('Unknown', creds)).error)
  const out = await listModels('OpenAI', creds)
  assert.ok(out.error && !out.error.includes(creds))
  assert.equal(n, 1)
})
test('reasoning defaults use the fastest known supported level across models', () => {
  const auto = (service, id) =>
    JSON.parse(request({ ...s, service, [service]: id }, creds, items)[1].body)
  for (const id of models.OpenAI) {
    const body = auto('OpenAI', id)
    const expected = id.startsWith('gpt-4')
      ? undefined
      : ['gpt-5', 'gpt-5-mini', 'gpt-5-nano'].includes(id)
        ? 'minimal'
        : ['gpt-6.3-astra', 'gpt-6.2-sol'].includes(id)
          ? 'low'
          : 'none'
    assert.equal(body.reasoning?.effort, expected, id)
    assert.equal(body.generationConfig, undefined)
  }
  for (const id of models.Gemini) {
    const body = auto('Gemini', id)
    const low = ['gemini-3.1-pro-preview', 'gemini-4-carbon', 'gemini-4-neon', 'gemini-3.8-flash']
    assert.equal(
      body.generationConfig.thinkingConfig.thinkingLevel,
      low.includes(id) ? 'LOW' : 'MINIMAL',
      id,
    )
    assert.equal(body.reasoning, undefined)
  }
  assert.equal(auto('OpenAI', 'gpt-5-mini-2025-08-07').reasoning.effort, 'minimal')
  assert.equal(auto('OpenAI', 'gpt-5-unlisted').reasoning, undefined)
})
test('manual reasoning, model default and cache partitioning', async () => {
  const base = { ...s, OpenAI: 'gpt-5.4-mini' }
  const manual = validate({ ...base, effort: { OpenAI: 'high', Gemini: 'medium' } })
  const serviceDefault = validate({ ...base, effort: { ...base.effort, OpenAI: 'default' } })
  const body = (settings) => JSON.parse(request(settings, creds, items)[1].body)
  assert.deepEqual(body(manual).reasoning, { effort: 'high' })
  assert.equal(
    body({ ...manual, service: 'Gemini' }).generationConfig.thinkingConfig.thinkingLevel,
    'MEDIUM',
  )
  assert.equal(body(serviceDefault).reasoning, undefined)
  const key = await cacheId(base, items[0])
  assert.notEqual(await cacheId(manual, items[0]), key)
  assert.notEqual(await cacheId(serviceDefault, items[0]), key)
  assert.equal(await cacheId({ ...base, concurrency: 1 }, items[0]), key)
  assert.equal(await cacheId({ ...base, effort: { ...base.effort, OpenAI: 'none' } }, items[0]), key)
})
test('v1 and v2 upgrades preserve custom concurrency and migrate defaults', () => {
  const { effort, concurrency, adaptive, ...old } = s
  assert.equal(concurrency, 8)
  assert.equal(adaptive, true)
  old.version = 1
  assert.deepEqual(validate(old), s)
  const v2 = { ...old, version: 2, effort, concurrency: 4 }
  assert.deepEqual(validate(v2), s)
  for (const n of [1, 2, 3, 5, 6])
    assert.deepEqual(validate({ ...v2, concurrency: n }), { ...s, concurrency: n, adaptive: false })
  assert.throws(() => validate({ ...v2, concurrency: 7 }))
  for (let n = 1; n <= 32; n++) assert.equal(validate({ ...s, concurrency: n }).concurrency, n)
  for (const adaptive of [null, 1, 'true']) assert.throws(() => validate({ ...s, adaptive }))
  for (const concurrency of [0, 33, '2', 2.5]) assert.throws(() => validate({ ...s, concurrency }))
  assert.throws(() => validate({ ...old, concurrency: 1 }))
  assert.throws(() => validate({ ...s, effort: { ...effort, secret: 'no' } }))
  assert.throws(() => validate({ ...s, effort: { ...effort, OpenAI: 'none' } }))
  assert.throws(() => validate({ ...s, effort: { ...effort, Gemini: 'none' } }))
  assert.throws(() => validate({ ...s, OpenAI: 'gpt-5-mini', effort: { ...effort, OpenAI: 'max' } }))
})
test('adaptive window ramps to 32, backs off on latency and pressure, and recovers', () => {
  const pool = new PageWindow(defaults)
  const wave = (ms) =>
    Array.from({ length: pool.limit }, () => pool.enter()).forEach((f) => f('success', ms))
  for (const n of [12, 18, 27, 32, 32]) {
    wave(350)
    assert.equal(pool.limit, n)
  }
  wave(2400)
  assert.equal(pool.limit, 24)
  const pressure = Array.from({ length: 24 }, () => pool.enter())
  pressure.forEach((done, i) => done(i < 9 ? 'pressure' : 'success', 180))
  assert.equal(pool.limit, 12)
  wave(350)
  assert.equal(pool.limit, 18)
  for (let i = 0; i < 10; i++) pool.enter()('pressure', 15)
  assert.equal(pool.limit, 1)
  wave(200)
  wave(200)
  assert.equal(pool.limit, 2)
  assert.equal(pool.running, 0)
})
test('fixed concurrency never adjusts and abort removes pending permits', async () => {
  const pool = new PageWindow({ concurrency: 3, adaptive: false })
  for (const outcome of ['pressure', 'success', 'neutral']) {
    const active = Array.from({ length: 3 }, () => pool.enter())
    const ctrl = new AbortController()
    const waiting = pool.wait(ctrl.signal)
    ctrl.abort()
    await assert.rejects(waiting, { name: 'AbortError' })
    assert.equal(pool.waiters.size, 0)
    active.forEach((done) => done(outcome, 12000))
    assert.equal(pool.limit, 3)
  }
})
test('artifact parity and permission allowlist', async () => {
  const files = unzipSync(await readFile('Interline.zip'))
  assert.deepEqual(Object.keys(files).sort(), (await readdir('Interline')).sort())
  for (const [name, data] of Object.entries(files)) {
    assert.deepEqual(Buffer.from(data), await readFile('Interline/' + name))
    if (!name.endsWith('.png'))
      assert.doesNotMatch(
        new TextDecoder().decode(data),
        /fake-session-only|test-gem-session|sk-[\w-]{25,}|AIza[\w-]{25,}|<all_urls>/,
      )
  }
  const manifest = JSON.parse(new TextDecoder().decode(files['manifest.json']))
  assert.equal(manifest.name, 'Interline')
  assert.deepEqual(manifest.permissions, ['activeTab', 'scripting', 'contextMenus', 'storage'])
  assert.deepEqual(manifest.host_permissions, [
    'https://api.openai.com/*',
    'https://generativelanguage.googleapis.com/*',
  ])
  assert.ok(!manifest.content_scripts)
})
