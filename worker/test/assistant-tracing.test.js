import assert from 'node:assert/strict'
import test from 'node:test'
import { traceAssistantChat } from '../src/assistant-tracing.js'

const env = {
  ASSISTANT_ENV: 'qa',
  LANGSMITH_API_KEY: 'test-key',
  LANGSMITH_PROJECT_ID: '00000000-0000-4000-8000-000000000001',
  LANGSMITH_TRACING: 'true',
}
const startTime = '2026-11-24T12:00:00.000Z'
const sessionKey = 'private-session-key'

test('starts no network work without explicit tracing and a project ID', t => {
  const fetch = t.mock.method(globalThis, 'fetch')
  const ctx = { waitUntil: () => assert.fail('tracing should be disabled') }
  const turn = { result: Response.json({ answer: 'Olá!' }), sessionKey, startTime }
  traceAssistantChat({ ...env, LANGSMITH_TRACING: undefined }, ctx, turn)
  traceAssistantChat({ ...env, LANGSMITH_API_KEY: undefined }, ctx, turn)
  traceAssistantChat({ ...env, LANGSMITH_PROJECT_ID: 'invalid' }, ctx, turn)
  assert.equal(fetch.mock.callCount(), 0)
})

test('captures status and groups turns without sending text by default', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 202 }))
  const pending = []
  const ctx = { waitUntil: promise => pending.push(promise) }
  const first = Response.json({ answer: 'Resposta privada', cards: [{ title: 'Título privado' }] })
  traceAssistantChat(env, ctx, { result: first, message: 'Mensagem privada', sessionKey, startTime })
  traceAssistantChat(env, ctx, {
    result: Response.json({ detail: 'Erro privado' }, { status: 503 }),
    message: 'Outra mensagem', sessionKey, startTime,
  })
  assert.equal((await first.json()).answer, 'Resposta privada')
  await Promise.all(pending)
  const runs = fetch.mock.calls.map(call => JSON.parse(call.arguments[1].body))
  const success = runs.find(run => run.outputs.status === 200)
  const failure = runs.find(run => run.outputs.status === 503)
  assert.deepEqual(success.inputs, {})
  assert.deepEqual(success.outputs, { status: 200, activity_count: 1 })
  assert.equal(success.session_id, env.LANGSMITH_PROJECT_ID)
  assert.equal(failure.error, 'Chat HTTP 503')
  assert.equal(success.extra.metadata.thread_id, failure.extra.metadata.thread_id)
  assert.notEqual(success.extra.metadata.thread_id, sessionKey)
  assert.doesNotMatch(JSON.stringify(runs), /privad|Outra mensagem/)
})

test('captures filtered text when enabled and handles a rejected trace', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 429 }))
  const warn = t.mock.method(console, 'warn', () => {})
  const pending = []
  traceAssistantChat({ ...env, LANGSMITH_CAPTURE_CONTENT: 'true', LANGSMITH_WORKSPACE_ID: 'workspace-id' },
    { waitUntil: promise => pending.push(promise) }, {
      result: Response.json({ answer: 'Confira https://exemplo.invalid/segredo ou ligue (11) 91234-5678.' }),
      message: 'ana@example.invalid, CPF 123.456.789-01, Bearer secret',
      sessionKey, startTime,
    })
  await Promise.all(pending)
  const [url, request] = fetch.mock.calls[0].arguments
  const run = JSON.parse(request.body)
  assert.equal(url, 'https://api.smith.langchain.com/runs')
  assert.equal(request.headers['X-Api-Key'], 'test-key')
  assert.equal(request.headers['X-Tenant-Id'], 'workspace-id')
  assert.equal(run.inputs.message, '[e-mail], CPF [documento], [credencial]')
  assert.match(run.outputs.answer, /\[link\].*\[telefone\]/)
  assert.deepEqual(warn.mock.calls[0].arguments, ['assistant_langsmith_rejected', { status: 429, reason: 'other' }])
})

test('omits private grades from traces even when capture is enabled', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 202 }))
  const pending = []
  traceAssistantChat({ ...env, LANGSMITH_CAPTURE_CONTENT: 'true' }, { waitUntil: promise => pending.push(promise) }, {
    result: Response.json({ answer: 'Média privada 5,75', notes_operation: 'grades_lookup', private_notes: true }),
    message: 'E em Inglês?', sessionKey, startTime,
  })
  await Promise.all(pending)
  const run = JSON.parse(fetch.mock.calls[0].arguments[1].body)
  assert.deepEqual(run.inputs, {})
  assert.deepEqual(run.outputs, { status: 200, operation: 'grades_lookup' })
})

test('omits administrative questions and results even with text capture enabled', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 202 }))
  const pending = []
  const ctx = { waitUntil: promise => pending.push(promise) }
  const settings = { ...env, LANGSMITH_CAPTURE_CONTENT: 'true' }
  traceAssistantChat(settings, ctx, {
    result: Response.json({ answer: 'Pessoa Privada · 18 acessos', private_admin: true }),
    message: 'Quem mais usa o Kanban?', sessionKey, startTime,
  })
  traceAssistantChat(settings, ctx, {
    result: Response.json({ detail: 'Limite diário' }, { status: 429 }),
    message: 'Quem mais usa o Kanban?', sessionKey, startTime,
  })
  await Promise.all(pending)
  const runs = fetch.mock.calls.map(call => JSON.parse(call.arguments[1].body))
  assert.deepEqual(runs.map(run => run.inputs), [{}, {}])
  assert.deepEqual(runs.map(run => run.outputs), [
    { status: 200, operation: 'admin_analytics' }, { status: 429, operation: 'admin_analytics' },
  ])
})
