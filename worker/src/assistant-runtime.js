import { answerAdminAnalytics, isAdminAnalytics } from './assistant-admin-analytics.js'
import { activitySearch, classes, resolveClass } from './assistant-agenda.js'
import { linkedActivity, prepare, runConfirmation, safeFields } from './assistant-card-flow.js'
import { fail, id, isBlocked, normalize, showDate } from './assistant-common.js'
import { reserveQuota } from './assistant-quota.js'
import { completion } from './assistant-groq.js'
import { kanbanFollowup, kanbanReadFailure, readMyKanban, taskSourceQuestion, taskSourceRequest } from './assistant-kanban-read.js'
import { answerNotes, isNotesMessage, mentionsPrivateGrade } from './assistant-notes.js'
import { directTeacherIntent, teacherLocation } from './assistant-teacher.js'
import { observed } from './assistant-telemetry.js'
import { localDate } from './local-date.js'

const fallback = 'Posso ajudar com a Agenda, as Notas, o Kanban e a grade de professores. O que você gostaria de fazer?'

function summarize(state, message, answer) {
  state.history = [...(state.history ?? []), { message, answer }].slice(-4)
}

function isRecentActivityCardRequest(text) {
  return /^(?:pode )?(?:cria|criar|crie|faz|fazer|faca) (?:um |uma |o |a )?(?:card|cartao) (?:p|pra|para) (?:eu )?(?:(?:estudar|revisar) (?:p|pra|para) )?(?:isso|isto|ela|ele|essa|esse|esta|este|essa (?:prova|atividade|tarefa|materia)|esse (?:quiz|trabalho|evento))(?: por favor)?$/.test(text)
}

const helpOptions = {
  1: 'Agenda: consulte provas e atividades. Você pode perguntar “Qual foi minha última prova?”',
  2: 'Kanban: prepare um card. Você pode pedir “Crie um card para estudar matemática”.',
  3: 'Cadê o Professor: consulte a grade de um professor. Qual professor você quer procurar?',
  4: 'Notas: consulte seu caderno, calcule uma meta ou simule uma nota. Você pode perguntar “Como estou em Banco de Dados?”',
}

const affirmative = /^(?:s|sim|isso|correto|confirmo|ok|okay)$/
const explicitCreate = /^(?:(?:pode )?(?:cria|criar|crie|crie o|cria o|criar o|cria os|crie os) (?:cards?|cartao|cartoes)|(?:pode )?cria(?:r)? (?:os dois|as duas))$/
const shortCreate = /^(?:cria|criar|crie|pode criar)$/
const nextTask = /^(?:(?:qual|quando)(?: e| sera)? )?(?:(?:a|minha) )?proxima tarefa(?: da minha turma)?$/
const bothSources = /^(?:(?:os |as )?(?:dois|duas)|ambos|ambas|(?:a )?agenda e (?:o )?kanban|(?:o )?kanban e (?:a )?agenda)$/
const classSource = /^(?:as |a |os |o )?(?:(?:da|de) )?(?:turma|agenda|sala|atividades(?: da (?:minha )?turma)?)(?: mesmo| msm)?$/
const personalSource = /^(?:os |o |as |a )?(?:meus )?(?:cards?|cartoes)(?: do (?:meu )?kanban)?$/
const teacherSchedule = '[Abrir Cadê o Professor](https://tech-2d.github.io/web/professores/)'
const teacherNext = `Para ver a próxima aula, consulte a grade em ${teacherSchedule}. Aqui no chat, posso consultar a aula prevista para agora ou daqui a algumas horas.`
const teacherHelp = /^como (?:eu )?(?:(?:posso|consigo) )?(?:vejo|ver|consulto|consultar|encontro|encontrar|acesso|acessar) (?:(?:os? |as? )?(?:horarios?|grades?|aulas?) (?:dos? |das? |de )?(?:professores|professoras)|(?:o )?cade o professor)$/
const teacherGuide = [
  'Escreva o nome do professor e, se quiser, diga daqui a quanto tempo.',
  '',
  '- “Onde a professora Helena está agora?”',
  '- “Onde o professor Caio estará daqui a 30 minutos?”',
  '',
  `Para ver os horários do dia ou da semana, use a grade em ${teacherSchedule}.`,
].join('\n')

function taskSourceIntents(text) {
  const agenda = { action: 'agenda' }
  const kanban = { action: 'kanban_read' }
  if (/\bsemana$/.test(text)) return [{ ...agenda, period: 'this_week' }, { ...kanban, period: 'this_week' }]
  if (/\b(?:hoje|amanha)$/.test(text)) {
    const period = text.endsWith('amanha') ? 'tomorrow' : 'today'
    return [agenda, { ...kanban, period }]
  }
  return [agenda, kanban]
}

function directJointRead(text) {
  const parts = text.split(/ e (?=(?:onde|cade|quais?|o que|o q|oq|mostra|liste|consulta)\b)/)
  if (parts.length !== 2) return null
  const [first, second] = parts
  const exams = /^(?:quais provas (?:eu )?tenho|que provas (?:eu )?tenho|quais (?:sao )?as (?:minhas )?provas)$/
  const examIntent = { action: 'agenda', types: ['prova'] }
  const teacher = directTeacherIntent(exams.test(first) ? second : first, {})
  if (!teacher?.teacher) return null
  if (exams.test(first)) return [examIntent, { action: 'teacher', ...teacher }]
  if (exams.test(second)) return [{ action: 'teacher', ...teacher }, examIntent]
  return null
}

function askForActivity(state, options, intent, study) {
  state.awaiting = { kind: 'card_activity', options, intent, study }
  return { answer: 'Qual atividade você quer vincular ao card? Responda com o número.\n' +
    options.map((row, i) => `${i + 1}. ${row.title}`).join('\n'), cards: options }
}

async function prepareSelectedActivity(env, state, selected, intent, study, authorization, traceId) {
  const activity = await linkedActivity(env, selected.id)
  const preview = proposal => observed(traceId, 'kanban_prepare', () => prepare(env, state, proposal, [activity], authorization))
  if (intent) return preview(intent)
  const forStudy = study || activity.type === 'prova'
  const fields = {
    title: `${forStudy ? 'Estudar para' : 'Organizar'} ${activity.title}`.slice(0, 160),
    description: `${forStudy ? 'Revisar o conteúdo para' : 'Preparar-se para'} ${activity.title}, da Agenda de ${showDate(activity.date)}.`.slice(0, 3000),
  }
  return preview({ fields })
}

async function routeChat(env, state, body, account, authorization, persist, { traceId, now }) {
  const message = body.message.trim()
  const today = localDate(now)
  const text = normalize(message)
  if (isAdminAnalytics(message)) {
    if (isBlocked(message)) return { answer: fallback, cards: [], private_admin: true }
    return answerAdminAnalytics(env, message, authorization, now)
  }
  const explicitTaskRead = taskSourceRequest.test(text) || kanbanFollowup.test(text) || personalSource.test(text)
  if (mentionsPrivateGrade(message) || (!explicitTaskRead && isNotesMessage(message, state.notes))) {
    if (isBlocked(message)) return { answer: fallback, cards: [], private_notes: true }
    const result = await observed(traceId, 'notes', () => answerNotes(env, body, state, authorization, today, now))
    delete state.lastKanbanQuery
    return { cards: [], ...result }
  }
  delete state.notes
  const finish = result => {
    summarize(state, message, result.answer)
    return { cards: [], ...result }
  }
  if (isBlocked(message)) return finish({ answer: fallback })
  const pending = state.draft
  const kanbanEnabled = Boolean(env.AGENDA_KANBAN && env.KANBAN_ORIGIN)
  const awaiting = body.activity_id ? null : state.awaiting
  delete state.awaiting
  if (awaiting?.kind === 'help' && /^\d+$/.test(text)) {
    if (!awaiting.options.includes(text)) {
      state.awaiting = awaiting
      return finish({ answer: 'Escolha um dos números do menu.' })
    }
    if (text === '3') state.awaiting = { kind: 'teacher', matches: [], minutes: 0 }
    return finish({ answer: helpOptions[text] })
  }
  if (!body.activity_id && /^(?:(?:o ?que|oq|q) (?:eu )?(?:faco|posso fazer)(?: aqui| agora)?|(?:o ?que|oq|q) (?:voce|vc) (?:faz|pode fazer)|como (?:isso |voce |vc )?funciona)$/.test(text)) {
    state.awaiting = { kind: 'help', options: kanbanEnabled ? ['1', '2', '3', '4'] : ['1', '3', '4'] }
    const items = ['1. Agenda — consulte provas e atividades']
    if (kanbanEnabled) items.push('2. Kanban — consulte ou prepare cards')
    items.push('3. Cadê o Professor — consulte a grade')
    items.push('4. Notas — consulte notas e simule médias')
    return finish({ answer: 'Escolha um número ou escreva o que você precisa.\n\n' + items.join('\n') })
  }
  if (!body.activity_id && teacherHelp.test(text)) return finish({ answer: teacherGuide })
  const latestExam = !body.activity_id &&
    /^(?:(?:qual|quando)(?: foi| era| e)? )?(?:a )?(?:minha )?(?:ultima prova|prova mais recente|prova anterior)(?: da minha turma| que (?:eu )?tive)?$/.test(text)
  const nextExam = !body.activity_id &&
    /^(?:(?:qual|quando)(?: e| sera)? )?(?:(?:a|minha) )?proxima prova(?: da minha turma)?$/.test(text)
  const contextualConfirmation = awaiting?.kind === 'confirm_card' && awaiting.draftId === pending?.id &&
    (affirmative.test(text) || shortCreate.test(text))
  if (!body.activity_id && pending && (explicitCreate.test(text) || contextualConfirmation)) {
    if (awaiting) state.awaiting = awaiting
    const drafts = pending.state === 'batch' ? pending.drafts : [pending]
    const defaults = drafts.map(draft => ({ ...draft.fields, draft_id: draft.id, board_id: draft.board_id, column_id: draft.column_id }))
    if (body.draft && body.draft.draft_id !== pending.id) throw fail(409, 'Use a prévia mais recente.')
    const creation = pending.state === 'batch'
      ? { items: body.draft?.items ?? defaults }
      : { fields: body.draft?.fields ?? defaults[0] }
    try {
      return finish(await observed(traceId, 'kanban_confirmation', () =>
        runConfirmation(env, state, { ...creation, draft_id: pending.id, action: 'create' }, authorization, persist)))
    } catch (error) {
      error.operation = 'kanban_confirmation'
      throw error
    }
  }
  if (kanbanEnabled && awaiting?.kind === 'card_activity' && /^\d+$/.test(text)) {
    const selected = awaiting.options[Number(text) - 1]
    if (!selected) return finish(askForActivity(state, awaiting.options, awaiting.intent, awaiting.study))
    return finish(await prepareSelectedActivity(env, state, selected, awaiting.intent, awaiting.study, authorization, traceId))
  }
  if (kanbanEnabled && !body.activity_id && isRecentActivityCardRequest(text)) {
    const options = (state.recent ?? []).filter(row => row.id)
    if (!options.length) return finish({ answer: 'Qual atividade você quer vincular ao card?' })
    const study = /\b(?:estudar|revisar)\b/.test(text)
    if (options.length > 1) return finish(askForActivity(state, options, null, study))
    return finish(await prepareSelectedActivity(env, state, options[0], null, study, authorization, traceId))
  }
  let available
  const agendaSearch = intent => observed(traceId, 'agenda', () =>
    activitySearch(env, intent, body.preferred_class || state.lastClass, today, now, available))
  const agendaRead = async (intent, target) => {
    const result = await agendaSearch(intent)
    delete target.lastKanbanQuery
    if (result.needsClass) {
      target.awaiting = { kind: 'class', intent }
      return { answer: intent.class_name ? 'Não reconheci essa turma. Qual turma você quer consultar?' : 'Não encontrei sua turma salva aqui. Pode me dizer qual turma quer consultar?' }
    }
    target.lastClass = result.turma ?? state.lastClass
    target.lastQuery = intent
    target.recent = result.cards ?? []
    return { answer: result.answer, cards: target.recent }
  }
  const locate = async (intent, target = state) => {
    const answer = await observed(traceId, 'teacher', () => teacherLocation(env, target, intent))
    delete target.lastKanbanQuery
    return answer
  }
  const kanbanRead = async (intent, target = state) => {
    if (intent.scope === 'shared') return { answer: 'Esta consulta cobre apenas o Meu Kanban, onde ficam seus quadros pessoais.' }
    if (intent.scope === 'foreign') return { answer: 'Só posso consultar os quadros pessoais da sua conta.' }
    const { action, inherit, scope, all_boards: allBoards, ...filters } = intent
    const query = { ...(inherit ? target.lastKanbanQuery : null), ...filters }
    if (allBoards) delete query.board
    if (filters.period || filters.deadline) {
      for (const key of ['period', 'deadline', 'start_date', 'end_date']) {
        if (!Object.hasOwn(filters, key)) delete query[key]
      }
    }
    const result = await observed(traceId, 'kanban_read', () => readMyKanban(env, account, authorization, query, today))
    if (result.kanban_result) target.lastKanbanQuery = query
    return result
  }
  const parallelRead = async requests => {
    const labels = { agenda: 'Agenda', teacher: 'Cadê o Professor', teacher_next: 'Cadê o Professor', kanban_read: 'Meu Kanban' }
    const errors = { agenda: 'Não consegui consultar a Agenda agora. Tente novamente.',
      teacher: 'Não consegui consultar a grade agora. Tente novamente.', kanban_read: kanbanReadFailure }
    const outcomes = await Promise.allSettled(requests.map(async intent => {
      const target = { ...state }
      const result = intent.action === 'agenda' ? await agendaRead(intent, target)
        : intent.action === 'kanban_read' ? await kanbanRead(intent, target)
        : { answer: intent.action === 'teacher_next' ? teacherNext : await locate(intent, target) }
      return { target, result }
    }))
    if (outcomes.every(outcome => outcome.status === 'rejected')) throw outcomes[0].reason
    const response = { answer: '' }
    const answers = outcomes.map((outcome, index) => {
      const { action } = requests[index]
      let answer = errors[action]
      if (outcome.status === 'fulfilled') {
        const { target, result } = outcome.value
        if (target.awaiting && !state.awaiting) state.awaiting = target.awaiting
        if (action === 'agenda' && result.cards) {
          state.lastClass = target.lastClass
          state.lastQuery = target.lastQuery
          state.recent = response.cards = result.cards
        }
        if (action === 'teacher') state.teacher = target.teacher
        if (result.kanban_result) {
          response.kanban_result = result.kanban_result
          state.lastKanbanQuery = target.lastKanbanQuery
        }
        answer = result.answer
      }
      return `**${labels[action]}**\n\n${answer}`
    })
    if (!response.kanban_result && requests.some(request => request.action !== 'kanban_read')) delete state.lastKanbanQuery
    response.answer = answers.join('\n\n')
    return response
  }
  const chooseSource = () => {
    state.awaiting = { kind: 'task_source', text }
    return finish({ answer: taskSourceQuestion })
  }
  if (kanbanEnabled && !body.activity_id) {
    if (awaiting?.kind === 'task_source') {
      const [agenda, kanban] = taskSourceIntents(awaiting.text)
      if (kanban.period === 'today' || kanban.period === 'tomorrow') {
        const date = kanban.period === 'today' ? today : addDays(today, 1)
        Object.assign(agenda, { start_date: date, end_date: date })
      }
      if (bothSources.test(text)) return finish(await parallelRead([agenda, kanban]))
      if (affirmative.test(text)) {
        state.awaiting = awaiting
        return finish({ answer: taskSourceQuestion })
      }
      if (classSource.test(text)) return finish(await agendaRead(agenda, state))
      if (kanbanFollowup.test(text) || personalSource.test(text)) return finish(await kanbanRead(kanban))
    }
    if (taskSourceRequest.test(text)) return chooseSource()
    if (kanbanFollowup.test(text)) {
      const followup = /^e /.test(text)
      return finish(await kanbanRead(followup && state.lastKanbanQuery
        ? { inherit: true } : { limit: followup ? state.lastQuery?.limit : undefined }))
    }
    if (personalSource.test(text)) return finish(await kanbanRead({}))
  }
  const joint = !body.activity_id && directJointRead(text)
  if (joint) return finish(await parallelRead(joint))
  const possibleJoint = / (?:e|tambem) (?:(?:onde|cade|quais?|o que|oq|mostra|liste|consulta)\b)/.test(text)
  const directTeacher = !body.activity_id && !possibleJoint && directTeacherIntent(text, state)
  if (directTeacher) return finish({ answer: await locate(directTeacher) })
  const teacherChoices = awaiting?.kind === 'teacher' ? awaiting : null
  if (teacherChoices?.suggestion && /^(?:s|sim|isso|correto)$/.test(text)) {
    return finish({ answer: await locate({
      selectedTeacher: teacherChoices.matches[0], offset_minutes: teacherChoices.minutes,
    }) })
  }
  if (teacherChoices?.matches.length && /^\d+$/.test(text)) {
    const teacher = teacherChoices.matches[Number(text) - 1]
    if (!teacher) {
      state.awaiting = awaiting
      return finish({ answer: 'Escolha um dos números da lista.' })
    }
    return finish({ answer: await locate({ selectedTeacher: teacher, offset_minutes: teacherChoices.minutes }) })
  }
  if (!latestExam && !nextExam && teacherChoices && /^\p{L}+(?: \p{L}+){0,5}$/u.test(text) &&
      !/\b(?:nao|cancela|quais?|agenda|kanban|cards?|provas?|atividades?|tem|ola|oi|valeu)\b/.test(text)) {
    return finish({ answer: await locate({ teacher: text, offset_minutes: teacherChoices.minutes }) })
  }
  let intent = latestExam ? { action: 'latest_exam', limit: 1 }
    : nextExam ? { action: 'agenda', period: 'next_exam', limit: 1 }
    : !body.activity_id && nextTask.test(text) ? { action: 'agenda', types: ['tarefa'], limit: 1 } : null
  if (!intent && awaiting?.kind === 'class') {
    available = await observed(traceId, 'classes', () => classes(env))
    const chosen = resolveClass(message, available)
    if (chosen) {
      intent = { ...awaiting.intent, class_name: chosen }
    } else if (/^(?:turma )?\d+(?: [a-z]+){0,4}$|^\d+[a-z]$/.test(text)) {
      state.awaiting = awaiting
      return finish({ answer: 'Não reconheci essa turma. Qual turma você quer consultar?' })
    }
  }
  intent ??= await completion(env, {
    message, today, history: state.history ?? [], previous_query: state.lastQuery ?? null,
    previous_kanban_query: state.lastKanbanQuery ?? null,
    teacher_context: state.teacher ?? null, draft_fields: pending?.state === 'draft' && !pending.submitted ? pending.fields : null,
    recent_activities: (state.recent ?? []).map(({ id, title, date }) => ({ id, title, date })),
    selected_activity: body.activity_id ?? null, kanban_enabled: Boolean(env.AGENDA_KANBAN && env.KANBAN_ORIGIN),
  }, traceId)
  if (!body.activity_id && intent.action === 'parallel_read') return finish(await parallelRead(intent.requests))
  if (kanbanEnabled && !body.activity_id && intent.action === 'choose_task_source') return chooseSource()
  if (kanbanEnabled && !body.activity_id && intent.action === 'kanban_read') return finish(await kanbanRead(intent))
  if (intent.action === 'teacher_next') {
    delete state.lastKanbanQuery
    return finish({ answer: teacherNext })
  }
  if (intent.action === 'teacher') return finish({ answer: await locate(intent) })
  if (intent.action === 'agenda' || intent.action === 'latest_exam') {
    return finish(await agendaRead(intent, state))
  }
  if (intent.action === 'edit_card' && pending?.state === 'draft' && !pending.saved && !pending.submitted) {
    const fields = safeFields({ ...pending.fields, ...intent.fields })
    if (fields.due_date && fields.due_date < today) return finish({ answer: 'O prazo precisa ser hoje ou uma data futura.' })
    state.draft = { ...pending, id: id(), fields }
    state.awaiting = { kind: 'confirm_card', draftId: state.draft.id }
    return finish({ answer: 'Atualizei a prévia. Confira o card e confirme para criar.', kanban: state.draft })
  }
  if (intent.action === 'prepare_card' && env.AGENDA_KANBAN && env.KANBAN_ORIGIN) {
    const recent = state.recent ?? []
    let selected = body.activity_id ? [body.activity_id] : []
    if (!selected.length && Array.isArray(intent.activity_ids)) {
      selected = [...new Set(intent.activity_ids.filter(value => recent.some(row => row.id === value)))].slice(0, 6)
    }
    if (intent.link_required === true && !selected.length) {
      const result = await agendaSearch(intent)
      if (result.needsClass) {
        state.awaiting = { kind: 'class', intent }
        return finish({ answer: 'Qual turma devo consultar para encontrar a atividade?' })
      }
      const options = (result.cards ?? []).filter(row => row.id)
      state.recent = options
      if (!options.length) return finish({ answer: 'Não encontrei uma atividade para vincular.' })
      if (options.length > 1) return finish(askForActivity(state, options, intent))
      selected = [options[0].id]
    }
    const activities = selected.length ? await Promise.all(selected.map(value => linkedActivity(env, value))) : [null]
    return finish(await observed(traceId, 'kanban_prepare', () => prepare(env, state, intent, activities, authorization)))
  }
  let answer = intent.action === 'reply' && typeof intent.answer === 'string' ? intent.answer.trim().slice(0, 800) : fallback
  if (!answer || isBlocked(answer) || (answer === answer.toUpperCase() && /\p{L}/u.test(answer))) answer = fallback
  return finish({ answer })
}

export async function runChat(env, state, body, account, authorization, persist, options = {}) {
  const { operation = id(), receipt, record, traceId, now = new Date() } = options
  const quota = await observed(traceId, 'quota_reserve', () => reserveQuota(env, account, operation))
  if (quota.completed && !receipt) {
    throw fail(409, 'Esta mensagem já foi processada. Envie uma nova mensagem para continuar.', 'message_already_processed')
  }
  let recorded = Boolean(receipt)
  const awaiting = state.awaiting
  try {
    const result = (receipt?.private_admin ? undefined : receipt) ?? await routeChat(env, state, body, account, authorization, persist, { traceId, now })
    if (record && !recorded) {
      await record(result)
      recorded = true
    }
    const charge = await observed(traceId, 'quota_finalize', quota.finalize)
    return { ...result, ...charge }
  } catch (error) {
    if (!recorded) {
      if (!state.awaiting && awaiting && (!awaiting.draftId || state.draft?.id === awaiting.draftId)) {
        state.awaiting = awaiting
      }
      await observed(traceId, 'quota_release', quota.release).catch(() => {})
    }
    throw error
  }
}
