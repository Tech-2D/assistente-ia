import { withAssistantReader } from './assistant-database.js'
import { people } from './assistant-teacher.js'
import { addDays, normalize, showDate, types, validDate } from './assistant-common.js'
import { localTime } from './local-date.js'

// The Agenda and its write policy recognize these classes before any approvals are stored.
const fixedAgendaClasses = [
  '2° TECH D', '2° TECH E', '2° TECH F', '2° TECH G', '2° TECH H', '2° TECH I',
  '3° TECH AD H', '3° TECH AD I', '3° TECH DS E', '3° TECH DS F', '3° TECH DS G',
]
const classKey = value => normalize(value).replace(/\b(\d+)o\b/g, '$1').replace(/\btec\b/g, 'tech')
const weekdays = ['domingo', 'segunda-feira', 'terça-feira', 'quarta-feira', 'quinta-feira', 'sexta-feira', 'sábado']

export function classes(env) {
  return withAssistantReader(env, readClasses)
}

async function readClasses(query) {
  const approved = await query('SELECT id FROM tech2d.assistant_class_catalog ORDER BY id')
  const classesByKey = new Map(fixedAgendaClasses.map(name => [classKey(name), name]))
  for (const { id } of approved) {
    const key = classKey(id)
    if (key && !classesByKey.has(key)) classesByKey.set(key, id)
  }
  return [...classesByKey.values()].sort((a, b) => a.localeCompare(b, 'pt-BR', { numeric: true }))
}

export function resolveClass(value, available) {
  const key = classKey(value)
  if (!key) return null
  const exact = available.find(name => classKey(name) === key)
  if (exact) return exact
  const short = /^(\d+)\s*([a-z])$/.exec(key)
  if (!short) return null
  const matches = available.filter(name => {
    const parts = classKey(name).split(' ')
    return parts[0] === short[1] && parts.at(-1) === short[2]
  })
  const unique = new Map(matches.map(name => [classKey(name), name]))
  return unique.size === 1 ? [...unique.values()][0] : null
}

function dates(intent, today) {
  if (intent.period === 'this_week') return [today, addDays(today, (7 - new Date(today + 'T12:00:00Z').getUTCDay()) % 7)]
  const start = validDate(intent.start_date) ? intent.start_date : today
  return [start, validDate(intent.end_date) ? intent.end_date : addDays(start, 6)]
}

function recurrenceInfo(row) {
  const model = row.recurrence
  if (!model?.active || model.deleted || !validDate(model.startDate)) return {}
  const days = Array.isArray(model.weekdays) && model.weekdays.length
    ? [...new Set(model.weekdays)].sort() : [new Date(model.startDate + 'T12:00:00Z').getUTCDay()]
  if (days.some(day => !Number.isInteger(day) || !weekdays[day])) return {}
  const frequency = new Intl.ListFormat('pt-BR').format(days.map(day => weekdays[day]))
  const interval = model.intervalWeeks ?? 1
  if (!Number.isInteger(interval) || interval < 1) return {}
  return {
    recurrence_summary: (interval === 1 ? `Toda ${frequency}` : `A cada ${interval} semanas, toda ${frequency}`) +
      (validDate(model.endDate) ? ` até ${showDate(model.endDate)}` : ''),
    was_overridden: ['title', 'type', 'subject', 'time'].some(field => {
      const value = field === 'time' ? model.time?.slice(0,5) : model[field]
      return (row[field] ?? null) !== (value ?? null)
    }),
  }
}

export function activitySearch(env, intent, preferredClass, today, now, available) {
  return withAssistantReader(env, query => searchActivities(query, intent, preferredClass, today, now, available))
}

async function searchActivities(query, intent, preferredClass, today, now, available) {
  available ??= await readClasses(query)
  const turma = resolveClass(intent.class_name ?? preferredClass, available)
  if (!turma && intent.general_only !== true) return { needsClass: true, available }
  const latestExam = intent.action === 'latest_exam'
  const nextExam = intent.period === 'next_exam'
  const [start, end] = latestExam ? ['-infinity', today] : dates(intent, today)
  if (!latestExam && (end < start || end > addDays(start, 366))) return { answer: 'Informe um período válido de até um ano.' }
  let teacher = null
  if (intent.teacher) {
    const matches = await people(query, intent.teacher)
    if (matches.length !== 1) return { answer: 'Qual nome completo ou apelido do professor devo procurar?' }
    teacher = matches[0]
  }
  const requestedTypes = latestExam || nextExam ? ['prova'] : Array.isArray(intent.types) ? intent.types.filter(type => Object.hasOwn(types, type)) : []
  const names = turma ? available.filter(name => classKey(name) === classKey(turma)) : []
  if (turma && classKey(turma).includes(' tech ')) {
    const parts = classKey(turma).split(' ')
    names.push(`${parts[0]}° TECH ${parts.slice(2).join(' ').toUpperCase()}`)
    names.push(`${parts[0]}º Tec ${parts.slice(2).join(' ').toUpperCase()}`)
  }
  const rows = await query(`
    SELECT c.id_atividade AS id, c.titulo AS title, c.tipo AS type, c.professor AS teacher,
      COALESCE(c.disciplina, c.disciplina_original) AS subject, c.data::text AS date, left(c.hora::text,5) AS time,
      (c.turma_original IS NULL AND c.id_turma IS NULL) AS is_general, a.apelido AS alias,
      occurrence.data AS recurrence
    FROM tech2d.catalogo_atividades_professores c
    LEFT JOIN tech2d.assistant_recurring_activities occurrence ON occurrence.id=c.referencia_recorrencia
    LEFT JOIN LATERAL (
      SELECT array_agg(apelido) AS apelido FROM tech2d.apelidos_disciplinas WHERE id_disciplina=c.id_disciplina
    ) a ON true
    WHERE c.data BETWEEN $1::date AND $2::date
      AND (($3::boolean AND c.turma_original IS NULL AND c.id_turma IS NULL) OR
        (NOT $3::boolean AND (COALESCE(c.turma,c.turma_original)=ANY($4::text[]) OR
          ($5::boolean AND c.turma_original IS NULL AND c.id_turma IS NULL))))
      AND (cardinality($6::text[])=0 OR c.tipo=ANY($6::text[]))
      AND ($7::bigint IS NULL OR c.id_professor=$7)
      AND (NOT $9::boolean OR c.data < $8::date OR c.hora::time <= $10::time)
      AND (NOT $11::boolean OR c.data > $8::date OR
        (c.data = $8::date AND (c.hora IS NULL OR c.hora::time > $10::time)))
      AND (c.referencia_recorrencia IS NULL OR c.data < $8::date OR
        (occurrence.data->>'active'='true' AND COALESCE(occurrence.data->>'deleted','false')!='true'))
    ORDER BY ${latestExam ? 'c.data DESC, c.hora DESC NULLS LAST' : 'c.data, c.hora NULLS LAST'}, c.id_atividade
    LIMIT ${latestExam ? 1 : 501}
  `, [start, end, intent.general_only === true, names, !latestExam && intent.include_general !== false,
    requestedTypes, teacher?.id ?? null, today, latestExam, localTime(now), nextExam || intent.future_only === true])
  if (rows.length > 500) return { answer: 'Encontrei muitas atividades. Tente um período menor.' }
  const subject = normalize(intent.subject)
  const subjectFiltered = subject ? rows.filter(row => [row.subject, ...(row.alias ?? [])].some(value => {
    const key = normalize(value)
    return key === subject || (subject.length >= 3 && key.split(' ').includes(subject))
  })) : rows
  const allowed = intent.allowed_subjects && new Set(intent.allowed_subjects)
  const filtered = allowed ? subjectFiltered.filter(row => [row.subject, ...(row.alias ?? [])].some(value =>
    allowed.has(normalize(value).replace(/\blingua inglesa\b/g, 'ingles')))) : subjectFiltered
  const uncertain = nextExam ? filtered.filter(row => row.date === today && !row.time) : []
  const upcoming = nextExam ? filtered.filter(row => row.date !== today || row.time) : filtered
  const limit = Number.isInteger(intent.limit) ? Math.max(1, Math.min(intent.limit, 30)) : nextExam ? 1 : 30
  const present = ({ alias, recurrence, ...row }) => ({
    ...row, ...recurrenceInfo({ ...row, recurrence }), type_label: types[row.type] ?? 'Atividade',
    url: 'https://tech-2d.github.io/web/#atividade=' + encodeURIComponent(row.id),
  })
  const cards = upcoming.slice(0, limit).map(present)
  const count = cards.length
  const destination = turma ? ` para ${turma}` : ''
  if (latestExam) return { turma, cards, answer: count
    ? `A última prova registrada na Agenda${destination} foi em ${showDate(cards[0].date)}.`
    : `Não encontrei provas anteriores na Agenda${destination}.` }
  const window = `de ${showDate(start)} a ${showDate(end)}`
  if (nextExam) {
    const answer = count ? `Encontrei ${count} ${count === 1 ? 'próxima prova' : 'próximas provas'} ${window}${destination}.`
      : `Não encontrei próximas provas ${window}${destination}.`
    const extra = uncertain.length ? '\n\nTambém há prova hoje sem horário. Não dá para saber se já começou.' : ''
    return { turma, answer: answer + extra, cards: [...cards, ...uncertain.slice(0, limit).map(present)] }
  }
  return { turma, cards, answer: count
    ? `Encontrei ${count} ${count === 1 ? 'atividade' : 'atividades'} ${window}${destination}.`
    : `Não encontrei atividades ${window}${destination} com esses filtros.` }
}
