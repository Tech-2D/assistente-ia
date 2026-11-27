import { kanbanRequest } from './assistant-card-flow.js'
import { addDays, fail, normalize, validDate } from './assistant-common.js'

export const taskSourceQuestion = 'Você quer as atividades da sua turma, seus cartões do Kanban ou ambos?'
export const taskSourceRequest = /^(?:e |entao )?(?:(?:o ?q(?:ue)?|qq|q) |quais (?:(?:sao )?as )?(?:tarefas )?)(?:eu |ainda )?(?:tenho|tem|falta) (?:(?:que|q|pra|para|p) )?faze(?:r)?(?: agora| hoje| amanha| (?:essa|esta) semana)?$/
export const kanbanFollowup = /^(?:e )?(?:(?:no|do|de) )?(?:meu )?(?:ka[nm]ba[nm]?|kambam)$/
export const kanbanReadFailure = 'Não consegui consultar o Meu Kanban agora. Tente novamente.'

export function kanbanReadResult(workspace, intent, today) {
  const { situation = 'open', deadline = 'any', limit = 10 } = intent
  const endOfWeek = addDays(today, (7 - new Date(today + 'T12:00:00Z').getUTCDay()) % 7)
  const [start, end] = intent.period === 'this_week' ? [today, endOfWeek]
    : intent.period === 'tomorrow' ? [addDays(today, 1), addDays(today, 1)]
    : intent.period === 'today' ? [today, today]
    : [intent.start_date, intent.end_date]
  if (intent.period === 'range' && (!validDate(start) || !validDate(end) || start > end)) {
    return { answer: 'Qual intervalo de datas você quer consultar no Meu Kanban?' }
  }
  const boards = (workspace?.boards ?? []).filter(board => !intent.board || normalize(board.name) === normalize(intent.board))
  if (intent.board && !boards.length) return { answer: 'Não encontrei esse quadro no seu Kanban pessoal.' }
  if (intent.board && boards.length > 1) return { answer: 'Encontrei mais de um quadro com esse nome. Posso consultar todos os seus quadros.' }
  const cards = boards.flatMap(board => {
    const columns = new Map(board.columns.map(column => [column.id, column]))
    return board.tasks.flatMap(task => {
      const column = columns.get(task.columnId)
      const due = validDate(task.dueDate) ? task.dueDate : null
      const status = column?.done ? 'done' : 'open'
      if (!column || (situation !== 'all' && situation !== status) ||
          (deadline === 'no_due' && due !== null) ||
          (deadline === 'overdue' && (!due || due >= today)) ||
          (start && (!due || due < start)) || (end && (!due || due > end))) return []
      return [{ title: task.title, board: board.name, due_date: due, situation: status }]
    })
  })
  cards.sort((a, b) => a.due_date === b.due_date ? 0 : a.due_date === null ? 1 : b.due_date === null ? -1
    : a.due_date.localeCompare(b.due_date))
  const visible = cards.slice(0, Math.min(limit, 10))
  const count = visible.length
  return {
    answer: count ? `Encontrei ${count} ${count === 1 ? 'cartão' : 'cartões'} no Meu Kanban.`
      : 'Não encontrei cartões no Meu Kanban com esses filtros.',
    kanban_result: { cards: visible, has_more: cards.length > count && !intent.limit },
  }
}

export async function readMyKanban(env, account, authorization, intent, today) {
  if (!env.AGENDA_KANBAN || !env.KANBAN_ORIGIN || !authorization) throw fail(503, kanbanReadFailure)
  const path = 'personalKanban/' + account.uid
  const response = await kanbanRequest(env, authorization, 'get', { path })
  if (!response.ok) {
    await response.body?.cancel().catch(() => {})
    const sessionError = [401, 403].includes(response.status)
    throw fail(sessionError ? response.status : 503, sessionError ? 'Entre novamente para consultar o Meu Kanban.' : kanbanReadFailure)
  }
  const { document } = await response.json()
  if (document !== null && (document?.path !== path || !Array.isArray(document.data?.boards))) {
    throw fail(503, kanbanReadFailure)
  }
  return kanbanReadResult(document?.data, intent, today)
}
