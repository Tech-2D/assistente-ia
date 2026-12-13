import { isAdminAnalytics } from './assistant-admin-analytics.js'
import { mentionsPrivateGrade } from './assistant-notes.js'

export const langsmithEndpoint = 'https://api.smith.langchain.com'
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

export function redactTraceText(text, maximum = 2000) {
  if (typeof text !== 'string') return undefined
  return text
    .replace(/https?:\/\/[^\s<>"']+/gi, '[link]')
    .replace(/[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.[\p{L}]{2,}/gu, '[e-mail]')
    .replace(/\bBearer\s+[^\s,;]+/gi, '[credencial]')
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, '[credencial]')
    .replace(/\b\d{3}[. ]?\d{3}[. ]?\d{3}[- ]?\d{2}\b/g, '[documento]')
    .replace(/(?:\+?55[-\s]?)?(?:\(\d{2}\)|\b\d{2})[-\s]?\d{4,5}[-\s]?\d{4}\b/g, '[telefone]')
    .slice(0, maximum)
}

export function langsmithSettings(env) {
  const project = env.LANGSMITH_PROJECT_ID?.trim()
  const key = env.LANGSMITH_API_KEY?.trim()
  if (!key || !uuid.test(project ?? '')) return null
  const headers = { 'Content-Type': 'application/json', 'X-Api-Key': key }
  if (env.LANGSMITH_WORKSPACE_ID) headers['X-Tenant-Id'] = env.LANGSMITH_WORKSPACE_ID
  return { project, key, headers }
}

export function traceAssistantChat(env, ctx, { result, message, sessionKey, startTime }) {
  const settings = langsmithSettings(env)
  if (env.LANGSMITH_TRACING !== 'true' || !settings) return
  const { project, headers } = settings
  const endTime = new Date().toISOString()
  const traceResponse = result.clone()
  let stage = 'response'
  ctx.waitUntil((async () => {
    const data = await traceResponse.json().catch(() => null)
    const privateNotes = data?.private_notes === true || mentionsPrivateGrade(message)
    const privateAdmin = data?.private_admin === true || isAdminAnalytics(message)
    const content = env.LANGSMITH_CAPTURE_CONTENT === 'true' && Boolean(data) && !privateNotes && !privateAdmin
    stage = 'thread'
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(sessionKey))
    const threadId = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
    const id = crypto.randomUUID()
    stage = 'send'
    const response = await fetch(langsmithEndpoint + '/runs', {
      method: 'POST',
      headers,
      redirect: 'manual',
      signal: AbortSignal.timeout(8000),
      body: JSON.stringify({
        id,
        session_id: project,
        name: 'D2 / chat',
        run_type: 'chain',
        start_time: startTime,
        end_time: endTime,
        inputs: { message: content ? redactTraceText(message) : undefined },
        outputs: {
          answer: content && result.ok ? redactTraceText(data?.answer) : undefined,
          status: result.status,
          ...(privateAdmin ? { operation: 'admin_analytics' } : privateNotes ? { operation: data?.notes_operation ?? 'notes' } : {
            activity_count: Array.isArray(data?.cards) ? data.cards.length : 0,
            kanban_state: data?.kanban?.state,
          }),
        },
        ...(result.ok ? {} : { error: `Chat HTTP ${result.status}` }),
        extra: { metadata: { thread_id: threadId, environment: env.ASSISTANT_ENV } },
      }),
    })
    if (!response.ok) {
      const detail = await response.text().catch(() => '')
      const reason = /workspace|tenant|organization/i.test(detail) ? 'workspace'
        : /dotted.order|trace.id|run.id/i.test(detail) ? 'trace'
        : /session|project/i.test(detail) ? 'project'
        : /api.key|authorization|credential/i.test(detail) ? 'credential'
        : /json|schema|input|body/i.test(detail) ? 'payload'
        : 'other'
      console.warn('assistant_langsmith_rejected', { status: response.status, reason })
    } else {
      await response.body?.cancel().catch(() => {})
    }
  })().catch(error => {
    const detail = String(error.message)
    const reason = /header|bytestring/i.test(detail) ? 'header'
      : /redirect/i.test(detail) ? 'redirect'
      : /request context|different request|i\/o/i.test(detail) ? 'request-context'
      : /cancel|abort|timeout/i.test(detail) ? 'timeout'
      : 'other'
    console.warn('assistant_langsmith_unavailable', { stage, name: error.name, reason })
  }))
}
