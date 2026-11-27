import { withAssistantReader } from './assistant-database.js'
import { normalize, showDate, zone } from './assistant-common.js'
import { localDate } from './local-date.js'

async function teacherCatalog(query) {
  return query(`
    SELECT p.id_professor AS id, p.nome AS name, COALESCE(array_agg(a.apelido) FILTER (WHERE a.apelido IS NOT NULL), '{}') AS aliases
    FROM tech2d.professores p LEFT JOIN tech2d.apelidos_professores a USING (id_professor)
    GROUP BY p.id_professor, p.nome ORDER BY p.nome
  `)
}

function matchPeople(rows, name) {
  const key = normalize(name)
  if (!key) return []
  const exact = rows.filter(row => [row.name, ...row.aliases].some(value => normalize(value) === key))
  return exact.length ? exact : rows.filter(row => key.length >= 3 &&
    [row.name, ...row.aliases].some(value => normalize(value).split(' ').some(word => word.startsWith(key))))
}

export async function people(query, name) {
  return matchPeople(await teacherCatalog(query), name)
}

function oneEditApart(a, b) {
  if (a === b || Math.abs(a.length - b.length) > 1) return false
  if (a.length > b.length) [a, b] = [b, a]
  let i = 0
  while (i < a.length && a[i] === b[i]) i++
  return a.length === b.length
    ? a.slice(i + 1) === b.slice(i + 1)
    : a.slice(i) === b.slice(i + 1)
}

function teacherName(text) {
  return text.replace(/^(?:(?:o|a) )?(?:professor(?:a)?(?: )?)?/, '').trim()
}

function teacherNameCandidates(text) {
  let candidate = teacherName(normalize(text))
  const candidates = [candidate]
  while (/^(?:no|na|nos|nas|do|da|dos|das|de|o|a)\s+/.test(candidate)) {
    candidate = candidate.replace(/^(?:no|na|nos|nas|do|da|dos|das|de|o|a)\s+/, '').trim()
    if (candidate) candidates.push(candidate)
  }
  return [...new Set(candidates)]
}

export function directTeacherIntent(text, state) {
  const relative = /\bdaqui(?: a)? (\d+) (h|hora|horas|min|minuto|minutos)$/.exec(text)
  const unsupported = /\b(?:amanha|ontem|segunda|terca|quarta|quinta|sexta|sabado|domingo|as \d|dia \d)\b|\bdaqui\b/.test(text) && !relative
  const request = text.replace(/\b(?:agora|nesse momento)$/, '').replace(/\bdaqui\b.*$/, '').trim()
  const direct = /^onde (ele|ela) (?:ta|esta|estara|vai estar|fica)$/.exec(request)
    ?? /^(?:cade|onde(?: (?:ta|esta|estara|vai estar|fica))?)\b *(.*)$/.exec(request)
    ?? /^(.*?) (?:ta|esta|estara|vai estar|fica) onde$/.exec(request)
  const followup = state.teacher && /^e (.+)$/.exec(request)
  if (!direct && !followup) return null
  const name = teacherName((direct ?? followup)[1])
  if (/\b(?:agenda|kanban|cards?|cartao|turmas?|aulas?|provas?|atividades?|trabalhos?|tarefas?|eventos?)\b/.test(name)) return null
  const offset = relative ? Number(relative[1]) * (relative[2].startsWith('h') ? 60 : 1) : 0
  const previous = /^(?:ele|ela|dele|dela)$/.test(name)
  return { teacher: previous ? state.teacher?.name ?? '' : name, offset_minutes: offset, unsupported_time: unsupported }
}

export async function teacherLocation(env, state, intent) {
  const candidates = teacherNameCandidates(intent.teacher ?? state.teacher?.name ?? '')
  const name = candidates[0] ?? ''
  if (intent.unsupported_time === true) return 'Posso consultar a grade para agora ou daqui a até 24 horas.'
  const minutes = intent.offset_minutes ?? state.teacher?.minutes ?? 0
  if (!Number.isInteger(minutes) || minutes < 0 || minutes > 1440) return 'Posso consultar a grade para agora ou daqui a até 24 horas.'
  if (!name && !intent.selectedTeacher) {
    state.awaiting = { kind: 'teacher', matches: [], minutes }
    return 'Qual professor você quer procurar?'
  }
  return withAssistantReader(env, query => locateTeacher(query, state, intent.selectedTeacher, candidates, minutes))
}

async function locateTeacher(query, state, selectedTeacher, candidates, minutes) {
  const name = candidates[0]
  const rows = selectedTeacher ? [] : await teacherCatalog(query)
  const matches = selectedTeacher ? [selectedTeacher]
    : candidates.map(candidate => matchPeople(rows, candidate)).find(result => result.length) ?? []
  if (!matches.length) {
    state.awaiting = { kind: 'teacher', matches: [], minutes }
    const similar = name.length >= 4 ? rows.filter(row =>
      [...row.aliases, ...normalize(row.name).split(' ')].some(value => oneEditApart(name, normalize(value)))) : []
    if (similar.length === 1) {
      const [suggestion] = similar
      const alias = suggestion.aliases.find(value => oneEditApart(name, normalize(value)))
      state.awaiting = { kind: 'teacher', matches: [suggestion], minutes, suggestion: true }
      return `Você quis dizer ${alias ?? suggestion.name}?`
    }
    return 'Não reconheci esse professor no cadastro. Qual nome ou apelido devo procurar?'
  }
  if (matches.length > 1) {
    state.awaiting = { kind: 'teacher', matches, minutes }
    return 'Encontrei mais de um professor. Responda com o número:\n' + matches.map((row, i) => `${i + 1}. ${row.name}`).join('\n')
  }
  const [teacher] = matches
  const instant = new Date(Date.now() + minutes * 60_000)
  const day = localDate(instant)
  const hour = new Intl.DateTimeFormat('pt-BR', { timeZone: zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(instant)
  const weekday = new Date(day + 'T12:00:00Z').getUTCDay()
  const lessons = await query(`
    SELECT disciplina, turma, andar, sala, hora_inicio, hora_fim FROM tech2d.assistant_teacher_schedule
    WHERE id_professor=$1 AND dia_semana=$2 AND hora_inicio <= $3::time AND hora_fim > $3::time
    ORDER BY hora_inicio, turma
  `, [teacher.id, weekday, hour])
  state.teacher = { name: teacher.name, minutes }
  const when = `${showDate(day)} às ${hour}`
  if (!lessons.length) return `Na grade, não encontrei aula de ${teacher.name} em ${when}. A grade só informa aulas previstas.`
  const details = lessons.map(row => [row.disciplina, row.turma, row.sala && `sala ${row.sala}`, row.andar && `andar ${row.andar}`].filter(Boolean).join(' · '))
  return `Para ${when}, a grade de ${teacher.name} prevê:\n${details.join('\n')}`
}
