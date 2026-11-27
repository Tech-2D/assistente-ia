import { conversationPolicy } from './assistant-policy.js'
import { fail, priorities, reference, types, validDate } from './assistant-common.js'
import { trace } from './assistant-telemetry.js'

const boundedText = (value, length) => typeof value === 'string' && value.length <= length
const bool = value => typeof value === 'boolean'
const integer = (value, min, max) => Number.isInteger(value) && value >= min && value <= max
const isObject = value => Boolean(value && typeof value === 'object' && !Array.isArray(value))
const oneOf = options => value => options.includes(value)
const activityId = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value)
const queryFields = {
  class_name: value => boundedText(value, 100),
  subject: value => boundedText(value, 180),
  teacher: value => boundedText(value, 180),
  types: value => Array.isArray(value) && value.length <= 5 &&
    value.every(type => typeof type === 'string' && Object.hasOwn(types, type)),
  period: oneOf(['this_week', 'next_exam']),
  start_date: validDate,
  end_date: validDate,
  limit: value => integer(value, 1, 30),
  general_only: bool,
  include_general: bool,
}
const cardFields = {
  title: value => boundedText(value, 160) && Boolean(value.trim()),
  description: value => boundedText(value, 3000),
  due_date: value => value === null || validDate(value),
  priority: value => priorities.has(value),
}

function validate(value, validators, keepNull = false) {
  if (!isObject(value)) throw new TypeError('invalid_intent_object')
  const result = {}
  for (const [key, check] of Object.entries(validators)) {
    if (!Object.hasOwn(value, key) || (!keepNull && value[key] === null)) continue
    if (!check(value[key])) throw new TypeError('invalid_intent_field')
    result[key] = value[key]
  }
  return result
}

const kanbanFields = {
  situation: oneOf(['open', 'done', 'all']),
  deadline: oneOf(['any', 'overdue', 'no_due']),
  period: oneOf(['today', 'tomorrow', 'this_week', 'range']),
  start_date: validDate,
  end_date: validDate,
  board: value => boundedText(value, 80) && Boolean(value.trim()),
  limit: value => integer(value, 1, 10),
  scope: oneOf(['personal', 'shared', 'foreign']),
  inherit: bool,
  all_boards: bool,
}

function intentFrom(value, readOnly = false) {
  if (!isObject(value)) throw new TypeError('invalid_intent_object')
  const action = value.action
  if (readOnly && !['agenda', 'teacher', 'teacher_next', 'kanban_read'].includes(action)) {
    throw new TypeError('invalid_read_action')
  }
  switch (action) {
    case 'reply':
      if (!boundedText(value.answer, 800) || !value.answer.trim()) throw new TypeError('invalid_intent_reply')
      return { action, answer: value.answer }
    case 'out_of_scope':
    case 'teacher_next':
      return { action }
    case 'teacher':
      return { action, ...validate(value, {
        teacher: value => boundedText(value, 180),
        offset_minutes: value => integer(value, 0, 1440),
        unsupported_time: bool,
      }) }
    case 'agenda':
      return { action, ...validate(value, queryFields) }
    case 'kanban_read':
      return { action, ...validate(value, kanbanFields) }
    case 'choose_task_source':
      return { action }
    case 'parallel_read': {
      if (!Array.isArray(value.requests) || value.requests.length < 2 || value.requests.length > 3) {
        throw new TypeError('invalid_read_requests')
      }
      const requests = value.requests.map(request => intentFrom(request, true))
      if (new Set(requests.map(request => request.action.replace('teacher_next', 'teacher'))).size !== requests.length) {
        throw new TypeError('duplicate_read_action')
      }
      return { action, requests }
    }
    case 'prepare_card': {
      const fields = validate(value.fields, cardFields, true)
      if (!fields.title) throw new TypeError('invalid_intent_title')
      return { action, fields, ...validate(value, {
        ...queryFields,
        activity_ids: value => Array.isArray(value) && value.length <= 30 && value.every(activityId),
        link_required: bool,
      }) }
    }
    case 'edit_card': {
      const fields = validate(value.fields, cardFields, true)
      if (!Object.keys(fields).length) throw new TypeError('invalid_intent_edit')
      return { action, fields }
    }
    default:
      throw new TypeError('unknown_intent_action')
  }
}

export async function completion(env, input, traceId) {
  const keys = [...new Set((env.GROQ_API_KEYS ?? '').split(',').map(key => key.trim()).filter(Boolean))].slice(0, 3)
  const overall = AbortSignal.timeout(16000)
  for (const [index, key] of keys.entries()) {
    if (overall.aborted) break
    const started = Date.now()
    let outcome = 'transport_failed'
    try {
      const result = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
        signal: AbortSignal.any([overall, AbortSignal.timeout(6500)]),
        body: JSON.stringify({
          model: env.GROQ_MODEL, temperature: 0.2, max_completion_tokens: 900,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: conversationPolicy },
            { role: 'user', content: JSON.stringify(input) },
          ],
        }),
      })
      if (!result.ok) {
        outcome = 'http_' + result.status
        await result.body?.cancel()
        if ([401, 403, 429].includes(result.status) || result.status >= 500) continue
        break
      }
      outcome = 'invalid_intent'
      const content = (await result.json())?.choices?.[0]?.message?.content
      if (typeof content !== 'string' || content.length > 16000) continue
      const intent = intentFrom(JSON.parse(content))
      outcome = 'ok'
      return intent
    } catch {
      // A badly formatted reply may be recovered by the next configured key.
    } finally {
      trace(traceId, 'groq', started, outcome, { attempt: index + 1 })
    }
  }
  throw fail(503, 'Não consegui interpretar a mensagem agora. Tente novamente em instantes.', 'interpretation_unavailable')
}
