import { blockedExpressions } from './assistant-policy.js'

export const zone = 'America/Sao_Paulo'
export const types = { prova: 'Prova', tarefa: 'Tarefa', trabalho: 'Trabalho', licao: 'Lição', evento: 'Evento' }
export const reference = /^[a-zA-Z0-9_-]{1,80}$/
export const priorities = new Set(['none', 'low', 'medium', 'high'])
export const id = () => crypto.randomUUID().replaceAll('-', '')
export const normalize = value => String(value ?? '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
export const showDate = date => date.split('-').reverse().join('/')
export const fail = (status, message, code) => Object.assign(new Error(message), { status, code })

export function addDays(day, days) {
  const instant = new Date(day + 'T12:00:00Z')
  instant.setUTCDate(instant.getUTCDate() + days)
  return instant.toISOString().slice(0, 10)
}

export function validDate(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value
}

export function isBlocked(text) {
  const normalized = ' ' + normalize(text.toLowerCase().replace(/[013457]/g, n => ({0:'o',1:'i',3:'e',4:'a',5:'s',7:'t'})[n])) + ' '
  return blockedExpressions.some(term => normalized.includes(' ' + term + ' '))
}
