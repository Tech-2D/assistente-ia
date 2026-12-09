import assert from 'node:assert/strict'
import test from 'node:test'
import { answerAdminAnalytics, isAdminAnalytics } from '../src/assistant-admin-analytics.js'

const now = new Date('2026-12-09T12:00:00Z')

test('routes the four administrative questions with Brasília dates and forwards the original authorization', async () => {
  for (const [message, expected] of [
    ['Qual é o usuario que mais usa a parte do Kanbam?', { from: '2026-11-10', to: '2026-12-09', mode: 'top', area: 'kanban' }],
    ['Qual usuario teve mais acesso no mês 9', { from: '2026-09-01', to: '2026-09-30', mode: 'top' }],
    ['Qual usuario teve mais acessos no dia 12/09', { from: '2026-09-12', to: '2026-09-12', mode: 'top' }],
    ['Quais usuarios entraram no sistema hoje', { from: '2026-12-09', to: '2026-12-09', mode: 'list' }],
    ['Quais usuários acessaram entre 01/12 e 05/12?', { from: '2026-12-01', to: '2026-12-05', mode: 'list' }],
    ['Quantas contas acessaram a Agenda ontem?', { from: '2026-12-08', to: '2026-12-08', mode: 'count', area: 'agenda' }],
  ]) {
    assert.equal(isAdminAnalytics(message), true)
    const env = { AGENDA_KANBAN: { async fetch(request) {
      assert.equal(request.headers.get('Authorization'), 'Bearer original')
      assert.deepEqual(Object.fromEntries(new URL(request.url).searchParams), expected)
      return Response.json({ from: expected.from, to: expected.to, coveredFrom: expected.to, total: 2,
        matched: 1, accounts: [{ label: 'Pessoa **A**', accesses: 4 }] })
    } } }
    const result = await answerAdminAnalytics(env, message, 'Bearer original', now)
    assert.equal(result.private_admin, true)
    assert.match(result.answer, expected.mode === 'count' ? /2 contas/ : /Pessoa \\\*\\\*A/)
    if (expected.from !== expected.to) assert.match(result.answer, /histórico disponível começa/)
  }
  assert.equal(isAdminAnalytics('Quais cards tenho no Kanban hoje?'), false)
  assert.equal(isAdminAnalytics('Qual é minha maior nota?'), false)
})

test('does not expose a denial payload or give a period clarification before checking permissions', async () => {
  const result = await answerAdminAnalytics({ AGENDA_KANBAN: { fetch: async () =>
    Response.json({ accounts: [{ label: 'Pessoa privada' }] }, { status: 403 }),
  } }, 'Quais usuários acessaram no dia 31/09?', 'Bearer fixture', now)
  assert.match(result.answer, /apenas para superadministradores/)
  assert.doesNotMatch(result.answer, /Pessoa privada|Qual período/)
})
