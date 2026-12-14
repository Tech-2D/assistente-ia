import assert from 'node:assert/strict'
import test from 'node:test'
import { issueFeedbackToken, saveFeedback } from '../src/assistant-feedback.js'

const env = { LANGSMITH_API_KEY: 'test-secret', LANGSMITH_PROJECT_ID: '00000000-0000-4000-8000-000000000001' }
const turn = { uid: 'account-one', session: 'isolated-session', requestId: 'ask-1',
  question: 'Confira pessoa@example.invalid', result: { answer: 'Resposta do D2' } }

async function readBatch(url, request) {
  assert.equal(url, 'https://api.smith.langchain.com/runs/multipart')
  assert.equal(request.method, 'POST')
  const payload = await new Response(request.body, { headers: request.headers }).formData()
  return new Map([...payload].map(([key, value]) => [key, JSON.parse(value)]))
}

test('sends the answer and vote together with stable IDs across retries', async t => {
  let stored
  const fetch = t.mock.method(globalThis, 'fetch', async (url, request) => {
    if (!request.method) return Response.json(stored.get('feedback.' + url.split('/').at(-1)))
    const batch = await readBatch(url, request)
    if (stored) {
      assert.deepEqual([...batch.keys()], [...stored.keys()])
      return new Response(null, { status: 409 })
    }
    stored = batch
    return new Response(null, { status: 202 })
  })
  const token = await issueFeedbackToken(env, turn)
  assert.equal(await saveFeedback(env, turn.uid, { token, score: 0, answer: 'texto adulterado' }), 0)
  const [run, inputs, outputs, , vote] = [...stored.values()]
  assert.deepEqual(inputs, { pergunta: 'Confira [e-mail]' })
  assert.deepEqual(outputs, { resposta: 'Resposta do D2' })
  assert.match(run.dotted_order, /^\d{8}T\d{12}Z[0-9a-f-]{36}$/)
  assert.equal(vote.run_id, run.id)
  assert.equal(vote.trace_id, run.trace_id)
  assert.equal(vote.key, 'd2_satisfacao')
  assert.equal(vote.score, 0)
  assert.equal(await saveFeedback(env, turn.uid, { token, score: 1 }), 0)
  assert.doesNotMatch(JSON.stringify([...stored.values()]), /isolated-session|account-one|adulterado/)
  assert.equal(fetch.mock.callCount(), 3)
})

test('refuses another account and altered tokens, and saves sensitive votes without text', async t => {
  const batches = []
  const fetch = t.mock.method(globalThis, 'fetch', async (url, request) => {
    batches.push(await readBatch(url, request))
    return new Response(null, { status: 202 })
  })
  const token = await issueFeedbackToken(env, turn)
  await assert.rejects(saveFeedback(env, 'other', { token, score: 1 }), { status: 403 })
  await assert.rejects(saveFeedback(env, turn.uid, { token: 'x' + token, score: 1 }), { status: 403 })
  await assert.rejects(saveFeedback(env, turn.uid, { token, score: 2 }), { status: 422 })
  assert.equal(fetch.mock.callCount(), 0)

  for (const [operation, flags] of [['notes', { private_notes: true }], ['admin_analytics', { private_admin: true }]]) {
    const rating = await issueFeedbackToken(env, { ...turn, requestId: operation, result: { ...turn.result, ...flags } })
    await saveFeedback(env, turn.uid, { token: rating, score: 1 })
  }
  assert.deepEqual(batches.map(batch => [...batch.values()][3].metadata.operation), ['notes', 'admin_analytics'])
  for (const batch of batches) {
    const [, inputs, outputs] = [...batch.values()]
    assert.deepEqual(inputs, {})
    assert.deepEqual(outputs, {})
  }
})
