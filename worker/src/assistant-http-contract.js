import { priorities, reference, validDate } from './assistant-common.js'

const activityPattern = /^[a-zA-Z0-9_-]{1,128}$/
const object = value => Boolean(value && typeof value === 'object' && !Array.isArray(value))
const matches = (pattern, value) => typeof value === 'string' && pattern.test(value)
const bounded = (value, max) => typeof value === 'string' && value.length <= max
const optional = (value, check) => value == null || check(value)
const identifier = value => matches(reference, value)
const destination = value => value === '' || identifier(value)

function cardFields(value) {
  return object(value) && bounded(value.title, 160) && bounded(value.description, 3000) &&
    optional(value.due_date, validDate) && priorities.has(value.priority) &&
    destination(value.board_id) && destination(value.column_id)
}

function confirmation(value) {
  if (!object(value) || !identifier(value.draft_id)) return false
  if (value.fields !== undefined && value.items !== undefined) return false
  if (value.fields !== undefined) return cardFields(value.fields)
  return Array.isArray(value.items) && value.items.length >= 2 && value.items.length <= 6 &&
    value.items.every(item => cardFields(item) && identifier(item.draft_id))
}

export function validChatBody(body) {
  return object(body) && bounded(body.message, 2000) && Boolean(body.message.trim()) &&
    optional(body.preferred_class, value => bounded(value, 100)) &&
    optional(body.activity_id, value => matches(activityPattern, value)) &&
    optional(body.request_id, identifier) && optional(body.draft, confirmation)
}

export function validConfirmationBody(body) {
  return object(body) && (body.action === 'create' && confirmation(body) ||
    body.action === 'cancel' && identifier(body.draft_id))
}
