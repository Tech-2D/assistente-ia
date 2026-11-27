import { assistantQuery } from './assistant-database.js'
import { fail, id, isBlocked, normalize, priorities, reference, validDate, zone } from './assistant-common.js'
import { localDate } from './local-date.js'

export function safeFields(value) {
  const title = typeof value?.title === 'string' ? value.title.trim() : ''
  const description = typeof value?.description === 'string' ? value.description : ''
  const due = value?.due_date ?? null
  if (!title || title.length > 160 || description.length > 3000 || (due !== null && !validDate(due)) ||
      !priorities.has(value?.priority ?? 'none') || isBlocked(title + ' ' + description)) {
    throw fail(422, 'Confira o título e os demais campos do card.')
  }
  return { title, description, due_date: due, priority: value.priority ?? 'none' }
}

export function kanbanRequest(env, authorization, action, payload = {}) {
  const headers = new Headers({ Origin: env.KANBAN_ORIGIN, 'Content-Type': 'application/json' })
  if (authorization) headers.set('Authorization', authorization)
  const request = new Request('https://agenda.internal/api/data', {
    method: 'POST',
    redirect: 'manual',
    signal: AbortSignal.timeout(10000),
    headers,
    body: JSON.stringify({ action, ...payload }),
  })
  return env.AGENDA_KANBAN.fetch(request)
}

async function kanban(env, authorization, action, payload = {}) {
  let result
  try {
    result = await kanbanRequest(env, authorization, action, payload)
  } catch (error) {
    console.error('assistant_kanban_unreachable', { action, name: error.name })
    throw fail(503, 'Não consegui acessar o Kanban agora. Tente novamente.')
  }
  if (!result.ok) {
    const details = await result.json().catch(() => null)
    const status = [401, 403, 409, 422].includes(result.status) ? result.status : 503
    throw fail(status, status < 500 && typeof details?.message === 'string' ? details.message : 'Não consegui confirmar a operação no Kanban. Tente novamente.')
  }
  const data = await result.json().catch(() => null)
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw fail(503, 'O Kanban retornou uma resposta inválida. Tente novamente.')
  }
  return data
}

export async function linkedActivity(env, activityId) {
  const [row] = await assistantQuery(env, 'read', `
    SELECT id_atividade AS id, titulo AS title, tipo AS type, data::text AS date, left(hora::text,5) AS time
    FROM tech2d.catalogo_atividades_professores WHERE id_atividade=$1 LIMIT 1
  `, [activityId])
  const now = new Intl.DateTimeFormat('pt-BR', { timeZone: zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date())
  const today = localDate(new Date())
  if (!row || row.date < today || (row.date === today && row.time && row.time <= now)) {
    throw fail(422, 'A atividade vinculada já aconteceu ou não está disponível.')
  }
  return row
}

export async function prepare(env, state, intent, activityList, authorization) {
  if (state.draft?.submitted && !state.draft.saved) return { answer: 'Confira a confirmação anterior antes de preparar outro card.' }
  const { boards = [], missing } = await kanban(env, authorization, 'kanban-destinations')
  const destinations = boards.filter(board => board.columns?.length).map(board => ({
    ...board, suggested_column_id: board.columns.find(column => !column.done && normalize(column.name) === 'a fazer')?.id ??
      board.columns.find(column => !column.done)?.id ?? board.columns[0].id,
  }))
  if (!destinations.length) {
    return { kanban: { state: 'missing' }, answer: missing === 'space'
      ? 'Abra o Kanban e crie seu espaço pessoal e seu primeiro quadro.'
      : 'Abra o Kanban e crie um quadro com uma coluna para salvar o card.' }
  }
  const board = destinations.length === 1 ? destinations[0] : null
  const drafts = activityList.map(activity => {
    const proposed = intent.fields ?? {}
    const title = activity && activityList.length > 1 ? `Estudar para ${activity.title}`.slice(0,160) : proposed.title
    const fields = safeFields({ ...proposed, title })
    if (fields.due_date && fields.due_date < localDate(new Date())) throw fail(422, 'O prazo precisa ser hoje ou uma data futura.')
    return {
      state: 'draft', id: id(), fields, boards: destinations, board_id: board?.id ?? null,
      column_id: board?.suggested_column_id ?? null, activity_ids: activity ? [activity.id] : [],
      activity_title: activity?.title ?? null, activity_date: activity?.date ?? null,
    }
  })
  state.draft = drafts.length === 1 ? drafts[0] : { state: 'batch', id: id(), drafts }
  state.awaiting = { kind: 'confirm_card', draftId: state.draft.id }
  return { answer: 'Confira a prévia e confirme para criar no Kanban.', kanban: state.draft }
}

export async function runConfirmation(env, state, body, authorization, persist) {
  const pending = state.draft
  if (!pending || body.draft_id !== pending.id) throw fail(409, 'Use a prévia mais recente.')
  if (body.action === 'cancel' && !pending.submitted && !pending.saved) {
    delete state.draft
    if (state.awaiting?.draftId === pending.id) delete state.awaiting
    return { answer: 'Prévia cancelada.', kanban: null }
  }
  if (body.action !== 'create') throw fail(422, 'Confira os dados do card.')
  const batch = pending.state === 'batch'
  const drafts = batch ? pending.drafts : [pending]
  const inputs = batch ? body.items : [body.fields]
  if (!Array.isArray(inputs) || inputs.length !== drafts.length) throw fail(422, 'Confira os dados de todas as prévias.')
  const cards = drafts.map((draft, index) => {
    const input = batch ? inputs.find(item => item?.draft_id === draft.id) : inputs[index]
    const fields = safeFields(input)
    const board = draft.boards.find(item => item.id === input?.board_id)
    if (!board || !reference.test(input.column_id ?? '') || !board.columns.some(column => column.id === input.column_id)) {
      throw fail(422, 'Escolha o quadro e a coluna na prévia.')
    }
    return {
      id: draft.id, boardId: board.id, columnId: input.column_id, title: fields.title,
      description: fields.description, dueDate: fields.due_date, priority: fields.priority, activityIds: draft.activity_ids,
    }
  })
  const fingerprint = JSON.stringify(cards)
  if (pending.submitted && pending.submitted !== fingerprint) throw fail(409, 'Essa prévia já foi confirmada com outros dados.')
  if (pending.saved) return pending.saved
  const retrying = Boolean(pending.submitted)
  if (!retrying) {
    for (const card of cards) {
      if (card.dueDate && card.dueDate < localDate(new Date())) throw fail(422, 'O prazo precisa ser hoje ou uma data futura.')
      if (card.activityIds.length) await linkedActivity(env, card.activityIds[0])
    }
    pending.submitted = fingerprint
    await persist()
  }
  let result
  try {
    result = batch
      ? await kanban(env, authorization, 'kanban-create-cards', { batchId: pending.id, cards })
      : await kanban(env, authorization, 'kanban-create-card', { card: cards[0] })
  } catch (error) {
    if (error.status === 409) delete state.draft
    else if (error.status === 422 || (!retrying && [401, 403].includes(error.status))) delete pending.submitted
    throw error
  }
  const saved = (batch ? result.results : [result]).map((item, index) => ({
    ...item, state: 'saved', activity_title: drafts[index].activity_title,
  }))
  pending.saved = {
    answer: batch ? `${saved.length} cards criados no Kanban.` : 'Card criado no Kanban.',
    kanban: batch ? { state: 'batch_saved', cards: saved } : saved[0],
  }
  if (state.awaiting?.draftId === pending.id) delete state.awaiting
  return pending.saved
}
