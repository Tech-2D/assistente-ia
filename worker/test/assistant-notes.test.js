import assert from 'node:assert/strict'
import test from 'node:test'
import { answerNotes, isNotesMessage } from '../src/assistant-notes.js'
import { traceAssistantChat } from '../src/assistant-tracing.js'

const now = new Date('2026-11-26T15:00:00Z')
const today = '2026-11-26'
const env = { AGENDA_KANBAN: {}, KANBAN_ORIGIN: 'https://tech-2d.github.io' }
const notebook = {
  formulaVersion: 'tech-2026-v1',
  modes: { s1: 'media', s2: 'notas' },
  grades: {
    'Banco de Dados': { s1avg: '7,00', s2n1: '6,00', s2Weight: 25 },
    'Estatística': { s1avg: '6,00', s2n1: '4,00', s2n2: '4,00' },
    'Língua Inglesa': { s1avg: '7,00', s2n1: '6,00', s2Weight: 25 },
    'Sociologia': { s2n1: '7,00' },
  },
}
const ask = (message, state = {}, options = {}) =>
  answerNotes(env, { message, preferred_class: '2° TECH D' }, state, 'Bearer test', today, now,
    { read: async () => notebook, ...options })

test('looks up the saved grades and distinguishes pending fields from zero', async () => {
  const result = await ask('Como estou em Banco de Dados?')
  assert.equal(result.notes_operation, 'grades_lookup')
  assert.equal(result.private_notes, true)
  assert.match(result.answer, /^Banco de Dados · 2026\n/)
  assert.match(result.answer, /N1 do 2º semestre: 6,00/)
  assert.match(result.answer, /Falta lançar: N2 do 2º semestre/)
})

test('uses configured weights for direct approval and the official final recovery calculation', async () => {
  const target = await ask('Quanto preciso tirar na N2 de Banco de Dados para passar direto?')
  assert.match(target.answer, /7,33 em N2 do 2º semestre/)
  const recovery = await ask('Quanto preciso tirar na recuperação de Estatística?')
  assert.match(recovery.answer, /7,33 para fechar a média final em 6/)
})

test('answers highest and lowest grades across the notebook and keeps ties and zero', async () => {
  const grades = {
    Inglês: { s1avg: '9,50', s1n1: '10,00', s2n1: '0,00' },
    Estatística: { s2n2: '9,50', rec: '4,00' },
  }
  const highest = 'Qual é minha maior nota?'
  const lowest = 'Qual é minha menor nota?'
  const options = { read: async () => ({ ...notebook, grades }) }
  assert.equal(isNotesMessage(highest), true)
  assert.equal(isNotesMessage(lowest), true)
  assert.deepEqual(await ask(highest, {}, options), {
    private_notes: true, notes_operation: 'grades_highest',
    answer: '### Sua maior nota em 2026 é 9,50\n\n- Inglês · Média informada do 1º semestre\n- Estatística · N2 do 2º semestre',
  })
  assert.deepEqual(await ask(lowest, {}, options), {
    private_notes: true, notes_operation: 'grades_lowest',
    answer: '### Sua menor nota em 2026 é 0,00\n\n- Inglês · N1 do 2º semestre',
  })
  assert.match((await ask(lowest, {}, { read: async () => ({ ...notebook, grades: { Inglês: {} } }) })).answer,
    /ainda não tem notas lançadas para comparar/)
})

test('answers direct approval across the year and distinguishes recovery and missing notes', async () => {
  const question = 'Eu já passei de ano direto então?'
  const fixture = grades => ({ read: async () => ({ ...notebook, grades, modes: { s1: 'media', s2: 'media' } }) })
  const passing = { s1avg: '7,00', s2avg: '8,00' }
  assert.equal(isNotesMessage(question), true)
  const direct = await ask(question, {}, fixture(Object.fromEntries(
    Array.from({ length: 18 }, (_, index) => [`Disciplina ${index + 1}`, passing]),
  )))
  assert.equal(direct.notes_operation, 'grades_year_outcome')
  assert.equal(direct.private_notes, true)
  assert.equal(direct.answer, '### Aprovação direta em 2026\n\n' +
    'Sim, pelo caderno, você passou direto em **18 disciplinas registradas**.\n\n' +
    'Confira o resultado oficial no boletim da escola.')
  const mixed = await ask(question, {}, fixture({
    Inglês: passing, Estatística: { s1avg: '6,00', s2avg: '6,00', rec: '6,00' },
    Sociologia: { s1avg: '7,00' }, Matemática: { s1avg: '5,00', s2avg: '5,00' },
  }))
  assert.match(mixed.answer, /Aprovação após recuperação \(1\)\*\*\n\n- Estatística/)
  assert.match(mixed.answer, /Notas pendentes \(1\)\*\*\n\n- Sociologia/)
  assert.match(mixed.answer, /Recuperação final pendente \(1\)\*\*\n\n- Matemática/)
  assert.doesNotMatch(mixed.answer, /Inglês/)
  const pending = await ask(question, {}, fixture({
    Sociologia: {}, Matemática: {}, Inglês: {}, Biologia: {}, Estatística: {},
  }))
  assert.match(pending.answer, /Notas pendentes \(5\)\*\*\n\n- Biologia\n- Estatística\n- Inglês\n- Matemática\n- Mais 1 disciplina/)
  assert.doesNotMatch(pending.answer, /Sociologia/)
  assert.match(pending.answer, /https:\/\/tech-2d.github.io\/web\/notas\//)
})

test('lists available disciplines alphabetically and narrows ambiguous matches', async () => {
  const result = await ask('Quero ver minhas notas')
  assert.equal(result.answer, 'Qual disciplina de 2026 você quer consultar?\n\n**Disciplinas com lançamentos**\n\n' +
    '- Banco de Dados\n- Estatística\n- Língua Inglesa\n- Sociologia')
  const state = {}
  const read = async () => ({ ...notebook, grades: { ...notebook.grades, 'Matemática 10-Modelagem': {}, 'Matemática 9-Banco de Dados': {} } })
  const ambiguous = await ask('Como estou em Matemática?', state, { read })
  assert.match(ambiguous.answer, /\*\*Disciplinas com nomes parecidos\*\*\n\n- Matemática 9-Banco de Dados\n- Matemática 10-Modelagem$/)
  assert.match((await ask('Matemática 9-Banco de Dados', state, { read })).answer, /^Matemática 9-Banco de Dados · 2026/)
})

test('simulates a decimal grade, preserving the scenario across clarification without writing it', async () => {
  const state = {}
  const opening = await ask('Se eu tirar 8,5 na N2, como fica minha média?', state)
  assert.match(opening.answer, /Qual disciplina/)
  assert.equal(isNotesMessage('Inglês', state.notes), true)
  const result = await ask('Inglês', state)
  assert.match(result.answer, /Simulação com 8,50 em N2 do 2º semestre/)
  assert.match(result.answer, /média anual: 7,59/)
  assert.equal(notebook.grades['Língua Inglesa'].s2n2, undefined)
  assert.match((await ask('Se eu tirar 100 na N2 de Inglês?')).answer, /valor de 0 a 10/)
})

test('summarizes risk separately from missing data and only asks Agenda for matched future exams', async () => {
  const summary = await ask('Quais matérias eu deveria priorizar?')
  assert.match(summary.answer, /Estatística — recuperação final/)
  assert.match(summary.answer, /Com lançamentos pendentes: .*Sociologia/)
  let query
  const result = await ask('Das matérias em que preciso melhorar, quais têm prova esta semana?', {}, {
    search: async (_env, intent, turma) => {
      query = { intent, turma }
      return { cards: [{ id: 'test' }] }
    },
  })
  assert.equal(query.turma, '2° TECH D')
  assert.deepEqual(query.intent.allowed_subjects, ['estatistica'])
  assert.equal(query.intent.future_only, true)
  assert.match(result.answer, /se a avaliação vale como N1 ou N2/)
  assert.equal(result.cards[0].id, 'test')
})

test('reads only through the authenticated notebook API and retries grade-year mismatches', async () => {
  const requests = []
  const readEnv = { ...env, AGENDA_KANBAN: { fetch: async request => {
    requests.push(request)
    return requests.length === 1 ? new Response(null, { status: 409 }) : Response.json({ notebook })
  } } }
  const result = await answerNotes(readEnv, { message: 'Como estou em Banco de Dados em 2025?', preferred_class: '2° TECH D' }, {}, 'Bearer test', today, now)
  assert.match(result.answer, /^Banco de Dados · 2025/)
  assert.deepEqual(requests.map(request => new URL(request.url).search), [
    '?academicYear=2025&gradeYear=2', '?academicYear=2025&gradeYear=3',
  ])
  assert.ok(requests.every(request => request.method === 'GET' && request.headers.get('Authorization') === 'Bearer test'))
  assert.match((await ask('Coloca 8 na N2 de Banco de Dados', {}, {
    read: () => assert.fail('writing requests should not load the notebook'),
  })).answer, /área de Notas/)
})

test('omits text, cards and numbers from the LangSmith payload for notes and continuation turns', async t => {
  const send = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 202 }))
  const pending = []
  const config = {
    LANGSMITH_API_KEY: 'test', LANGSMITH_PROJECT_ID: '00000000-0000-4000-8000-000000000001',
    LANGSMITH_TRACING: 'true', LANGSMITH_CAPTURE_CONTENT: 'true',
  }
  for (const [message, result] of [
    ['8,55', Response.json({ ...await ask('Como estou em Banco de Dados?'), cards: [{ title: 'Prova privada' }] })],
    ['Se eu tirar 8,55 na N2?', Response.json({ detail: 'Falha' }, { status: 503 })],
  ]) traceAssistantChat(config, { waitUntil: promise => pending.push(promise) }, {
    result, message, sessionKey: 'test-conversation', startTime: now.toISOString(),
  })
  await Promise.all(pending)
  for (const call of send.mock.calls) {
    const data = JSON.parse(call.arguments[1].body)
    assert.deepEqual(data.inputs, {})
    assert.ok(data.outputs.operation.startsWith('grades_') || data.outputs.operation === 'notes')
    assert.doesNotMatch(JSON.stringify(data), /8,55|Banco de Dados|Prova privada|activity_count|answer/)
  }
})
