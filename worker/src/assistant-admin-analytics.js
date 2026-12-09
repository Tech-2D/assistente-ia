import { addDays, normalize, showDate, validDate } from './assistant-common.js'
import { localDate } from './local-date.js'

const areas = [
  ['kanban', /\bkanba[nm]\b/, 'Kanban'],
  ['pegaki', /\b(?:notas|caderno de notas)\b/, 'Notas'],
  ['professores', /\b(?:professores|cade o professor)\b/, 'Cadê o Professor'],
  ['agenda', /\bagenda\b/, 'Agenda'],
]
const months = 'janeiro fevereiro marco abril maio junho julho agosto setembro outubro novembro dezembro'.split(' ')
const monthName = new RegExp(`\\b(?:em|de|no mes de) (${months.join('|')})(?: (?:de )?(\\d{4}))?\\b`)
const identity = /\b(?:quem|pessoas?|usuarios?|contas?|alunos?|ranking)\b/
const activity = /\b(?:us[ao]m?|usou|utiliza[m]?|utilizou|acess\w*|entr(?:a|am|ou|aram)|visita\w*|ativos?|log(?:ou|aram)|abri(?:u|ram))\b/
const restricted = 'Essa consulta está disponível apenas para superadministradores.'
const unavailable = 'Não consegui consultar as estatísticas agora. Tente novamente em instantes.'

export function isAdminAnalytics(message) {
  const text = normalize(message)
  return identity.test(text) && activity.test(text)
}

function queryPeriod(message, today) {
  const text = normalize(message)
  const [year, currentMonth] = today.split('-').map(Number)
  const pad = value => String(value).padStart(2, '0')
  if (/\bhoje\b/.test(text)) return [today, today]
  if (/\bontem\b/.test(text)) return [addDays(today, -1), addDays(today, -1)]
  const explicitDates = [...message.matchAll(/\b(\d{4}-\d{2}-\d{2})\b|\b(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?(?![\w/])/g)]
  if (explicitDates.length) {
    const dates = explicitDates.map(([, iso, day, month, chosenYear]) => iso ?? `${chosenYear || year}-${pad(month)}-${pad(day)}`)
    const [from, to = from] = dates
    const range = dates.length === 1 || (dates.length === 2 && /\b(?:entre|ate)\b| a /.test(text))
    return range && dates.every(validDate) && from <= to && to <= today ? [from, to] : null
  }
  if (/\b\d{1,2} de (?:janeiro|fevereiro|marco|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro)\b/.test(text)) return null

  const numeric = /\bmes\s+(?:(?:de|numero) )?(\d{1,2})(?:\s+(?:de )?(\d{4}))?\b/.exec(text)
  const named = monthName.exec(text)
  if (numeric || named || /\b(?:este mes|mes atual|mes passado)\b/.test(text)) {
    const previous = text.includes('mes passado')
    const month = numeric ? Number(numeric[1]) : named ? months.indexOf(named[1]) + 1
      : previous ? (currentMonth === 1 ? 12 : currentMonth - 1) : currentMonth
    if (month < 1 || month > 12) return null
    const chosenYear = Number(numeric?.[2] ?? named?.[2] ?? (previous && currentMonth === 1 ? year - 1 : year))
    const start = `${chosenYear}-${pad(month)}-01`
    const end = addDays(`${chosenYear + (month === 12 ? 1 : 0)}-${pad(month === 12 ? 1 : month + 1)}-01`, -1)
    return validDate(start) && start <= today ? [start, end > today ? today : end] : null
  }
  const recent = /\bultimos (\d+) dias\b/.exec(text)
  if (recent && (Number(recent[1]) < 1 || Number(recent[1]) > 90)) return null
  if (!recent && (/\b(?:dia|mes|ano|semana|periodo|amanha)\b/.test(text) || /\d\s*\/\s*\d/.test(message))) return null
  return [addDays(today, 1 - Number(recent?.[1] ?? 30)), today]
}

function markdownLabel(value, index) {
  const label = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, 140) : ''
  return label ? label.replace(/[\\`*_\[\]<>~]/g, '\\$&') : `Conta sem identificação ${index + 1}`
}

export async function answerAdminAnalytics(env, message, authorization, now) {
  const done = answer => ({ answer, cards: [], private_admin: true })
  const text = normalize(message)
  const area = areas.find(([, pattern]) => pattern.test(text))
  const mode = /\b(?:quantos|quantas|numero de|total de)\b/.test(text) ? 'count'
    : /\b(?:mais|ranking|campeao|campea)\b/.test(text) ? 'top' : 'list'
  const today = localDate(now)
  const period = queryPeriod(message, today)
  // Even a clarification must pass the API's permission check. Today is a harmless validation query.
  const [from, to] = period ?? [today, today]
  const params = new URLSearchParams({ from, to, mode: period ? mode : 'count' })
  if (area) params.set('area', area[0])
  let data
  try {
    if (!env.AGENDA_KANBAN || !authorization) return done(restricted)
    const result = await env.AGENDA_KANBAN.fetch(new Request('https://agenda.internal/api/admin/site-access/accounts?' + params, {
      headers: { Authorization: authorization }, redirect: 'manual', signal: AbortSignal.timeout(8000),
    }))
    if (!result.ok) {
      await result.body?.cancel().catch(() => {})
      return done([401, 403].includes(result.status) ? restricted : unavailable)
    }
    data = await result.json()
    if (!data || data.from !== from || data.to !== to || !Array.isArray(data.accounts)) return done(unavailable)
  } catch {
    return done(unavailable)
  }

  if (!period) return done('Qual período você quer consultar? Pode usar “hoje”, “12/09/2026”, “setembro de 2026” ou “últimos 30 dias”.')
  const label = area?.[2] ?? 'Portal'
  const requested = from === to ? showDate(from) : `${showDate(from)} a ${showDate(to)}`
  const heading = `**${label} · ${requested}**`
  if (!data.coveredFrom) return done(`${heading}\n\nNão há histórico disponível para esse período e área. A retenção é de até 90 dias.`)
  const coverage = data.coveredFrom > from ? `\n\nO histórico disponível começa em ${showDate(data.coveredFrom)}.` : ''
  if (mode === 'count') {
    const accounts = data.total === 1 ? '1 conta com acesso registrado.' : `${data.total} contas com acesso registrado.`
    return done(`${heading}\n\n${accounts}${coverage}`)
  }
  if (!data.accounts.length) return done(`${heading}\n\nNenhuma conta teve acesso registrado nesse período.${coverage}`)
  const intro = mode === 'top'
    ? data.matched === 1 ? 'Conta com mais acessos registrados' : `${data.matched} contas empatadas com mais acessos`
    : data.matched === 1 ? '1 conta com acesso registrado' : `${data.matched} contas com acesso registrado`
  const lines = data.accounts.map(({ label, accesses }, index) =>
    `- ${markdownLabel(label, index)} · ${accesses} ${accesses === 1 ? 'acesso' : 'acessos'}`)
  const cap = data.matched > data.accounts.length ? `\n\nMostrando ${data.accounts.length} de ${data.matched} contas.` : ''
  return done(`${heading}\n\n${intro}\n\n${lines.join('\n')}${cap}${coverage}\n\nOs acessos são contados por área, uma vez a cada intervalo de 30 minutos.`)
}
