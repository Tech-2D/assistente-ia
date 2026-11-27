import { activitySearch } from './assistant-agenda.js'
import { fail, normalize } from './assistant-common.js'
import { calculateSemesters } from './assistant-notes-formula.js'

const notesPath = 'https://tech-2d.github.io/web/notas/'
const gradesTopic = /\b(?:notas?|notaki|boletim|n[12]|media|medias|recuperacao|recuperacoes|caderno|passei|reprovei)\b/
const goalsTopic = /\b(?:passar(?: direto| de ano| em| na| no)|quanto (?:eu )?preciso(?: tirar| para passar)|quanto (?:eu )?tenho que tirar|como (?:eu )?estou em|se (?:eu )?(?:tirar|ficar com)|tirei|simula|simular|simule|simulacao|qual (?:foi )?a minha nota|em quais (?:materias|disciplinas)|preciso melhorar|materias (?:em risco|que devo priorizar)|quais (?:materias|disciplinas) (?:eu )?(?:devo|deveria|preciso) priorizar)\b/
const agendaTopic = /\b(?:provas?|avaliacoes?|agenda)\b/
const selectPriority = /\b(?:priorizar|preciso melhorar|preocupar|em risco|risco|precisam de atencao|recuperacao)\b/
const otherTopic = /\b(?:kanban|cards?|horario (?:do|da|de) professor|cade o professor)\b/
const writeRequest = /^(?:(?:voce )?(?:pode|consegue) )?(?:lanca|lance|lancar|coloca|coloque|colocar|registra|registre|registrar|salva|salve|salvar|altera|altere|alterar|corrige|corrija|corrigir|apaga|apague|apagar)\b/
const yearOutcome = /\b(?:passei|passo|reprovei|vou passar|vou reprovar|fui aprovad[ao]|estou aprovad[ao]|to aprovad[ao]|estou passand[oa])\b.*\b(?:de ano|no ano|em todas(?: as (?:materias|disciplinas))?)\b|^(?:(?:sera que|entao) )?(?:eu )?(?:ja )?(?:passei|passo|fui aprovad[ao]|estou aprovad[ao]) direto(?: entao)?$/
const situationLabel = {
  aprovado: 'aprovação direta', 'aprovado-rec': 'aprovação após recuperação',
  recuperacao: 'recuperação final', reprovado: 'abaixo da média final',
  andamento: 'em andamento', 'sem-notas': 'sem notas lançadas',
}
const aliases = {
  ingles: 'lingua inglesa', matematica: 'matematica', portugues: 'lingua portuguesa',
  'banco de dados': 'banco de dados', dad: 'aplicacao dinamica', mobile: 'aplicativo movel',
  bi: 'business intelligence', ia: 'inteligencia artificial',
}
const decimal = value => typeof value === 'string' && /^\d{1,2}(?:[,.]\d{1,2})?$/.test(value)
  && Number(value.replace(',', '.')) <= 10 ? Number(value.replace(',', '.')) : null
const format = value => value.toFixed(2).replace('.', ',')
const canonical = value => normalize(value).replace(/\blingua inglesa\b/g, 'ingles')
const includes = (text, phrase) => (' ' + text + ' ').includes(' ' + phrase + ' ')

export function isNotesMessage(message, context) {
  if (typeof message !== 'string') return false
  const text = normalize(message)
  return gradesTopic.test(text) || goalsTopic.test(text) || yearOutcome.test(text) || (!otherTopic.test(text) &&
    !/\b(?:provas?|aulas?|atividades?|tarefas?|agenda|professores?)\b/.test(text) &&
    Boolean(context && !/^\b(?:cade|onde|qual (?:e|foi) (?:a )?(?:proxima|ultima) prova|como funciona|o que voce pode fazer|oi|ola|obrigad[ao]|valeu)\b/.test(text)
      && (/^(?:e\b|em\b|na\b|no\b|\d|[a-z][a-z ]{1,60}$)/.test(text))))
}

export function mentionsPrivateGrade(message) {
  const text = normalize(message)
  return gradesTopic.test(text) || goalsTopic.test(text) || yearOutcome.test(text)
}

function classify(text, previous) {
  if (writeRequest.test(text)) return 'unsupported_write'
  if (yearOutcome.test(text)) return 'grades_year_outcome'
  if (/\b(?:maior|melhor) nota\b|\bnota mais alta\b/.test(text)) return 'grades_highest'
  if (/\b(?:menor|pior) nota\b|\bnota mais baixa\b/.test(text)) return 'grades_lowest'
  if (agendaTopic.test(text) && (selectPriority.test(text) || /\b(?:notas|medias)\b/.test(text))) return 'grades_exams'
  if (/\b(?:simula|simular|simule|simulacao|se (?:eu )?tirar|se (?:eu )?ficar com|e se)\b/.test(text)) return 'grades_simulate'
  if (/\b(?:quanto|qual|que nota|nota minima)\b.*\b(?:preciso|necessaria|passar|recuperacao|tenho que)\b/.test(text)
      || /\b(?:quanto (?:eu )?preciso|nota necessaria|passar direto)\b/.test(text)) return 'grades_target'
  if (selectPriority.test(text)) return 'grades_attention'
  if (previous?.awaiting && !/\b(?:notas?|boletim|media|caderno)\b/.test(text)) return previous.action
  return 'grades_lookup'
}

function subjectMatches(names, text) {
  const phrase = canonical(text)
  const exact = names.filter(name => canonical(name) === phrase)
  if (exact.length) return exact
  const full = names.filter(name => includes(phrase, canonical(name)))
  if (full.length) return full.filter(name => !full.some(other =>
    other !== name && includes(canonical(other), canonical(name)) && canonical(other) !== canonical(name)))
  const terms = Object.keys(aliases).filter(alias => includes(text, alias)).map(alias => canonical(aliases[alias]))
  const short = text.match(/\b(?:em|de|na|no) ([a-z][a-z ]+?)(?= (?:no|na|do|da|para|pra|se|em|n[12])\b|$)/g) ?? []
  for (const candidate of short) terms.push(canonical(candidate.replace(/^\w+ /, '')))
  return names.filter(name => terms.some(term => includes(canonical(name), term)))
}

function inputs(grades, modes) {
  const semester = prefix => ({
    mode: modes[prefix], n1: decimal(grades[prefix + 'n1']), n2: decimal(grades[prefix + 'n2']),
    avg: decimal(grades[prefix + 'avg']), weight: grades[prefix + 'Weight'] ?? 50,
  })
  return [semester('s1'), semester('s2'), decimal(grades.rec)]
}

function missingFields([first, second]) {
  return [first, second].flatMap((semester, index) => {
    const suffix = ` do ${index + 1}º semestre`
    return semester.mode === 'media'
      ? (semester.avg === null ? ['média' + suffix] : [])
      : ['n1', 'n2'].filter(key => semester[key] === null).map(key => key.toUpperCase() + suffix)
  })
}

function describeResult(result) {
  const values = [
    result.m1 === null ? null : `1º semestre: ${format(result.m1)}`,
    result.m2 === null ? null : `2º semestre: ${format(result.m2)}`,
    result.annual === null ? null : `média anual${result.situation === 'andamento' ? ' parcial' : ''}: ${format(result.annual)}`,
    result.final === null ? null : `média final: ${format(result.final)}`,
  ].filter(Boolean)
  return values.length ? `${values.join(' · ')}. Situação em Notas: ${situationLabel[result.situation]}.`
    : `Situação em Notas: ${situationLabel[result.situation]}.`
}

function gradeEntries(values) {
  const entries = values.slice(0, 2).flatMap((semester, index) => {
    const fields = semester.mode === 'media' ? ['avg'] : ['n1', 'n2']
    return fields.filter(field => semester[field] !== null).map(field => ({
      label: `${field === 'avg' ? 'Média informada' : field.toUpperCase()} do ${index + 1}º semestre`,
      grade: semester[field],
    }))
  })
  if (values[2] !== null) entries.push({ label: 'Recuperação final', grade: values[2] })
  return entries
}

function describeGrades(values, result) {
  const entries = gradeEntries(values).map(({ label, grade }) => `${label}: ${format(grade)}`)
  const missing = missingFields(values)
  return [...entries, describeResult(result), ...(missing.length ? ['Falta lançar: ' + missing.join(', ') + '.'] : [])].join('\n')
}

function fieldFrom(text, previous) {
  const fields = [...new Set(text.match(/\bn[12]\b/g) ?? [])]
  const key = fields.length === 1 ? fields[0]
    : fields.length > 1 ? null : /\brecuperacao\b/.test(text) ? 'rec' : /\bmedia\b.*\bsemestre\b/.test(text) ? 'avg' : previous?.key
  const explicit = [...text.matchAll(/\b(primeiro|segundo|[12](?:o)?)\s+semestre\b/g)]
  const semesters = new Set(explicit.map(match => /^(?:2|segundo)/.test(match[1]) ? 2 : 1))
  return { key, semester: semesters.size === 1 ? [...semesters][0] : semesters.size > 1 ? null : previous?.semester }
}

function fieldChoices(values, field) {
  return values.slice(0, 2).flatMap((semester, index) =>
    (field.semester && field.semester !== index + 1) ||
    (field.key === 'avg' ? semester.mode !== 'media' : semester.mode !== 'notas') ? [] : [index])
}

function targetAnswer(values, result, field) {
  if (field.key === 'rec' || result.situation === 'recuperacao' && !field.key) {
    if (result.needed === null) return 'O caderno ainda não indica uma nota necessária na recuperação final.'
    if (result.needed > 10) return 'Pelo caderno, mesmo 10 na recuperação final não fecha a média final em 6.'
    return `A nota necessária na recuperação final é ${format(result.needed)} para fechar a média final em 6.`
  }
  if (field.key) {
    const choices = fieldChoices(values, field)
    const blanks = choices.filter(index => values[index][field.key] === null)
    if (blanks.length > 1) return 'De qual semestre é essa avaliação?'
    if (!blanks.length) return choices.length ? 'Essa avaliação já tem nota lançada. Posso simular outra nota para ela.'
      : 'Esse campo não faz parte do modo de lançamento desse semestre em Notas.'
  }
  if (result.situation === 'aprovado') return 'Você já atingiu a média anual de 7 para passar direto.'
  if (!result.target) return result.needed !== null
    ? 'As médias do ano já estão lançadas. Posso calcular a meta para a recuperação final.'
    : 'Faltam notas no caderno para calcular uma meta. Abra Notas para conferir os lançamentos.'
  if (result.target.min === null) return 'Mesmo tirando 10 em todas as avaliações pendentes, a média anual fica abaixo de 7.'
  const missing = missingFields(values)
  return missing.length === 1
    ? `Para fechar a média anual em 7, você precisa de pelo menos ${format(result.target.min)} em ${missing[0]}.`
    : `Para fechar a média anual em 7, a meta é ${format(result.target.min)} em cada lançamento pendente, supondo a mesma nota em todos. Faltam: ${missing.join(', ')}.`
}

function simulatedNote(message) {
  const plain = message.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
  const match = /\b(?:tirar|simular(?: com)?|ficar com|nota(?: de)?|com)\s+(\d{1,2}(?:[,.]\d+)?)(?!\d|[,.]\d)/.exec(plain)
    ?? /^\s*(\d{1,2}(?:[,.]\d{1,2})?)\s*[.!?]?\s*$/.exec(plain)
  return decimal(match?.[1])
}

function simulate(values, field, grade) {
  if (grade === null) return 'Qual nota você quer simular? Informe um valor de 0 a 10, com até duas casas decimais.'
  if (!field.key) return 'Qual avaliação você quer simular? Informe N1, N2, média do semestre ou recuperação final.'
  if (field.key === 'rec') return `Simulação com recuperação final ${format(grade)}. ${describeResult(calculateSemesters(values[0], values[1], grade))}`
  const choices = fieldChoices(values, field)
  const blanks = choices.filter(candidateIndex => values[candidateIndex][field.key] === null)
  const [index] = choices.length === 1 ? choices : blanks.length === 1 ? blanks : []
  if (index === undefined) return choices.length ? 'De qual semestre é essa avaliação? Inclua a nota que você quer simular.'
    : 'Esse campo não faz parte do modo de lançamento desse semestre em Notas.'
  const scenario = [...values]
  scenario[index] = { ...scenario[index], [field.key]: grade }
  const result = calculateSemesters(...scenario)
  const label = field.key === 'avg' ? 'média' : field.key.toUpperCase()
  return `Simulação com ${format(grade)} em ${label} do ${index + 1}º semestre. ${describeResult(result)}` +
    (result.situation === 'andamento' ? ' Ainda há notas pendentes, então o resultado é parcial.' : '')
}

function rankedSubjects(notebook) {
  return Object.entries(notebook.grades).map(([name, grades]) => {
    const values = inputs(grades, notebook.modes)
    const result = calculateSemesters(...values)
    let reason
    if (result.situation === 'recuperacao') reason = 'recuperação final'
    else if (result.situation === 'reprovado') reason = 'média final abaixo de 6'
    else if (result.situation === 'andamento' && result.target?.min === null) reason = 'mesmo com 10 no que falta, não fecha média anual 7'
    else if (result.situation === 'andamento' && result.annual !== null && result.annual < 7) reason = 'média parcial abaixo de 7'
    return { name, reason, pending: missingFields(values).length > 0 }
  })
}

function describeYearOutcome(notebook, year) {
  const groups = {
    aprovado: [], 'aprovado-rec': [], recuperacao: [], reprovado: [], andamento: [], 'sem-notas': [],
  }
  for (const [name, grades] of Object.entries(notebook.grades)) {
    const { situation } = calculateSemesters(...inputs(grades, notebook.modes))
    groups[situation].push(name)
  }
  const pending = [...groups.andamento, ...groups['sem-notas']]
  const direct = groups.aprovado.length
  const bulletin = 'Confira o resultado oficial no boletim da escola.'
  const sections = [
    ['Aprovação após recuperação', groups['aprovado-rec']],
    ['Recuperação final pendente', groups.recuperacao],
    ['Média final abaixo de 6', groups.reprovado],
    ['Notas pendentes', pending],
  ].filter(([, subjects]) => subjects.length)
  if (!sections.length) {
    const subjects = direct === 1 ? '1 disciplina registrada' : `${direct} disciplinas registradas`
    return [`### Aprovação direta em ${year}`, `Sim, pelo caderno, você passou direto em **${subjects}**.`, bulletin].join('\n\n')
  }
  const answer = !groups.recuperacao.length && !groups.reprovado.length && !pending.length
    ? 'Pelo caderno, todas as disciplinas registradas atingiram a média, incluindo aprovação após recuperação.'
    : `**${direct}** ${direct === 1 ? 'disciplina com aprovação direta' : 'disciplinas com aprovação direta'} no caderno.`
  const limit = 4
  const details = sections.map(([label, subjects]) => {
    const names = subjects.toSorted((a, b) => a.localeCompare(b, 'pt-BR', { numeric: true }))
    const list = names.slice(0, limit).map(name => `- ${name}`)
    const extra = names.length - limit
    if (extra > 0) list.push(extra === 1 ? '- Mais 1 disciplina' : `- Mais ${extra} disciplinas`)
    return [`**${label} (${names.length})**`, list.join('\n')].join('\n\n')
  })
  const link = sections.some(([, subjects]) => subjects.length > limit) ? [notesPath] : []
  return [`### Situação em ${year}`, answer, ...details, ...link, bulletin].join('\n\n')
}

async function readNotesNotebook(env, authorization, academicYear, preferredClass) {
  const preferred = Number(normalize(preferredClass).match(/^[123](?=o?\b)/)?.[0])
  const grades = [preferred, 2, 3, 1].filter((value, index, list) => value && list.indexOf(value) === index)
  for (const gradeYear of grades) {
    const response = await env.AGENDA_KANBAN.fetch(new Request(
      `https://agenda.internal/api/pegaki?academicYear=${academicYear}&gradeYear=${gradeYear}`, {
        headers: { Authorization: authorization, Origin: env.KANBAN_ORIGIN },
        redirect: 'manual', signal: AbortSignal.timeout(6500),
      },
    ))
    if (response.status === 409) {
      await response.body?.cancel()
      continue
    }
    if (!response.ok) {
      await response.body?.cancel()
      throw fail(response.status === 401 || response.status === 403 ? response.status : 503,
        'Não consegui acessar seu caderno de Notas agora. Tente novamente.', 'notes_unavailable')
    }
    return (await response.json()).notebook
  }
  throw fail(503, 'Não consegui identificar o caderno desse ano letivo.', 'notes_unavailable')
}

function examsPeriod(text, today) {
  const weekday = new Date(today + 'T12:00:00Z').getUTCDay()
  if (/\b(?:proxima semana|semana que vem)\b/.test(text)) {
    const start = new Date(today + 'T12:00:00Z')
    start.setUTCDate(start.getUTCDate() + (8 - weekday) % 7 + (weekday === 1 ? 7 : 0))
    const end = new Date(start)
    end.setUTCDate(end.getUTCDate() + 6)
    return { start_date: start.toISOString().slice(0, 10), end_date: end.toISOString().slice(0, 10) }
  }
  if (/\bhoje\b/.test(text)) return { start_date: today, end_date: today }
  return { period: 'this_week' }
}

export async function answerNotes(env, body, state, authorization, today, now,
  { read = readNotesNotebook, search = activitySearch } = {}) {
  const text = normalize(body.message)
  const previous = state.notes
  const action = classify(text, previous)
  const year = Number(text.match(/\b(?:20[2-9]\d|2100)\b/)?.[0] ?? previous?.year ?? today.slice(0, 4))
  const preferredClass = body.preferred_class || state.lastClass
  const finish = (answer, extra = {}) => ({ answer, private_notes: true, notes_operation: action, ...extra })
  if (action === 'unsupported_write') return finish(`Você pode lançar ou corrigir notas na área de Notas: ${notesPath}`)
  if (!env.AGENDA_KANBAN || !env.KANBAN_ORIGIN) return finish('Seu caderno de Notas está indisponível neste ambiente.')
  const notebook = await read(env, authorization, year, preferredClass)
  if (!notebook || !Object.keys(notebook.grades).length) {
    return finish(`Não encontrei notas salvas na sua conta em ${year}. Confira em Notas: ${notesPath}`)
  }
  if (notebook.formulaVersion && notebook.formulaVersion !== 'tech-2026-v1') {
    return finish('A regra de cálculo deste caderno ainda não está disponível no chat. Confira em Notas.')
  }
  state.notes = { action, year }
  if (action === 'grades_year_outcome') return finish(describeYearOutcome(notebook, year))
  if (action === 'grades_highest' || action === 'grades_lowest') {
    const entries = Object.entries(notebook.grades).flatMap(([subjectName, grades]) =>
      gradeEntries(inputs(grades, notebook.modes)).map(entry => ({ ...entry, name: subjectName })))
    if (!entries.length) return finish(`Seu caderno de ${year} ainda não tem notas lançadas para comparar.`)
    const highest = action === 'grades_highest'
    const grade = (highest ? Math.max : Math.min)(...entries.map(entry => entry.grade))
    const tiedGrades = entries.filter(entry => entry.grade === grade)
      .map(({ name, label }) => `- ${name} · ${label}`)
    return finish(`### Sua ${highest ? 'maior' : 'menor'} nota em ${year} é ${format(grade)}\n\n${tiedGrades.join('\n')}`)
  }
  if (action === 'grades_attention' || action === 'grades_exams') {
    const ranked = rankedSubjects(notebook)
    const risks = ranked.filter(item => item.reason)
    const pending = ranked.filter(item => item.pending && !item.reason)
    if (action === 'grades_attention') {
      const lines = risks.map(({ name, reason }) => `• ${name} — ${reason}`)
      const summary = lines.length ? `Disciplinas que precisam de atenção (${year})\n${lines.join('\n')}`
        : `Entre as notas salvas de ${year}, nenhuma disciplina foi sinalizada.`
      return finish(summary + (pending.length ? '\n\nCom lançamentos pendentes: ' + pending.map(item => item.name).join(', ') + '.' : ''))
    }
    if (!risks.length) return finish(`Entre as notas salvas de ${year}, nenhuma disciplina foi sinalizada para cruzar com as provas.`)
    if (year !== Number(today.slice(0, 4))) return finish('Para cruzar as notas com as provas desta semana, use o caderno do ano letivo atual.')
    const result = await search(env, {
      action: 'agenda', ...examsPeriod(text, today), types: ['prova'], include_general: false,
      future_only: true, allowed_subjects: risks.map(item => canonical(item.name)),
    }, preferredClass, today, now)
    if (result.needsClass) return finish('Selecione sua turma na Agenda para eu cruzar as provas com as notas.')
    if (!result.cards) return finish(result.answer)
    if (!result.cards.length) return finish(`Não encontrei provas no período para as disciplinas sinalizadas nas notas de ${year}.`)
    return finish(`Provas das disciplinas sinalizadas nas notas de ${year}. Se quiser calcular a nota necessária, me diga se a avaliação vale como N1 ou N2.`, { cards: result.cards })
  }
  const names = Object.keys(notebook.grades)
  const matches = subjectMatches(names, text)
  const previousSubject = previous?.year === year && names.includes(previous.subject) ? previous.subject : null
  const explicitSubject = /\b(?:em|na|no) (?!n[12]\b|[12](?:o)? semestre\b|recuperacao\b)\p{L}{3,}/u.test(text)
  const name = matches.length === 1 ? matches[0] : !matches.length && !explicitSubject ? previousSubject : null
  const continuation = previous?.awaiting && previous.action === action && previous.year === year &&
    (!previousSubject || name === previousSubject)
  const field = fieldFrom(text, continuation ? previous.field : null)
  const grade = action === 'grades_simulate' ? simulatedNote(body.message) ?? (continuation ? previous.grade ?? null : null) : null
  state.notes.field = field
  if (!name) {
    state.notes.awaiting = true
    if (grade !== null) state.notes.grade = grade
    const options = (matches.length ? matches : names).toSorted((a, b) =>
      a.localeCompare(b, 'pt-BR', { numeric: true }))
    const list = options.map(option => '- ' + option).join('\n')
    const heading = matches.length > 1 ? 'Disciplinas com nomes parecidos' : 'Disciplinas com lançamentos'
    return finish(`Qual disciplina de ${year} você quer consultar?\n\n**${heading}**\n\n${list}`)
  }
  state.notes.subject = name
  const values = inputs(notebook.grades[name], notebook.modes)
  const result = calculateSemesters(...values)
  const answer = action === 'grades_target' ? targetAnswer(values, result, field)
    : action === 'grades_simulate' ? simulate(values, field, grade)
      : describeGrades(values, result)
  state.notes.awaiting = (action === 'grades_target' || action === 'grades_simulate') && answer.endsWith('?') ||
    action === 'grades_simulate' && /^(?:Qual|De qual)/.test(answer)
  if (state.notes.awaiting && grade !== null) state.notes.grade = grade
  return finish(`${name} · ${year}\n${answer}`)
}
