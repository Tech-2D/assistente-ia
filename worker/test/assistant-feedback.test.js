import assert from 'node:assert/strict'
import test from 'node:test'
import { issueFeedbackToken, saveFeedback } from '../src/assistant-feedback.js'

const env = { LANGSMITH_API_KEY: 'test-secret', LANGSMITH_PROJECT_ID: '00000000-0000-4000-8000-000000000001' }
const turn = { uid: 'account-one', session: 'isolated-session', requestId: 'ask-1',
  question: 'Confira pessoa@example.invalid', result: { answer: 'Resposta do D2' } }

test('a vote registers the original redacted turn and retries reuse the same identifiers', async t => {
  const stored = new Map()
  const fetch = t.mock.method(globalThis, 'fetch', async (url, request) => {
    if (request.method === 'GET') return Response.json(stored.get(url.split('/').at(-1)))
    const data = JSON.parse(request.body)
    if (stored.has(data.id)) return new Response(null, { status: 409 })
    stored.set(data.id, data)
    return new Response(null, { status: 201 })
  })
  const token = await issueFeedbackToken(env, turn)
  assert.equal(await saveFeedback(env, turn.uid, { token, score: 0, answer: 'texto adulterado' }), 0)
  const [run, vote] = [...stored.values()]
  assert.deepEqual(run.inputs, { pergunta: 'Confira [e-mail]' })
  assert.deepEqual(run.outputs, { resposta: 'Resposta do D2' })
  assert.equal(vote.run_id, run.id)
  assert.equal(vote.key, 'd2_satisfacao')
  assert.equal(vote.score, 0)
  const retried = await issueFeedbackToken(env, turn)
  assert.equal(await saveFeedback(env, turn.uid, { token: retried, score: 1 }), 0)
  assert.equal(stored.size, 2)
  assert.doesNotMatch(JSON.stringify([...stored.values()]), /isolated-session|account-one|adulterado/)
  assert.equal(fetch.mock.callCount(), 5)
})

test('refuses another account and altered tokens, and saves sensitive votes without text', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 201 }))
  const token = await issueFeedbackToken(env, turn)
  await assert.rejects(saveFeedback(env, 'other', { token, score: 1 }), { status: 403 })
  await assert.rejects(saveFeedback(env, turn.uid, { token: 'x' + token, score: 1 }), { status: 403 })
  await assert.rejects(saveFeedback(env, turn.uid, { token, score: 2 }), { status: 422 })
  assert.equal(fetch.mock.callCount(), 0)

  for (const [operation, flags] of [['notes', { private_notes: true }], ['admin_analytics', { private_admin: true }]]) {
    const rating = await issueFeedbackToken(env, { ...turn, requestId: operation, result: { ...turn.result, ...flags } })
    await saveFeedback(env, turn.uid, { token: rating, score: 1 })
  }
  const runs = fetch.mock.calls.filter(call => call.arguments[0].endsWith('/runs')).map(call => JSON.parse(call.arguments[1].body))
  assert.deepEqual(runs.map(run => run.extra.metadata.operation), ['notes', 'admin_analytics'])
  for (const run of runs) {
    assert.deepEqual(run.inputs, {})
    assert.deepEqual(run.outputs, {})
  }
})
