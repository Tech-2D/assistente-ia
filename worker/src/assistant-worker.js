import { issueFeedbackToken, saveFeedback } from './assistant-feedback.js'
import { isAdminAnalytics } from './assistant-admin-analytics.js'
import { DurableObject } from 'cloudflare:workers'
import { verifySession } from './auth.js'
import { readJson } from './read-json.js'
import { portalAccessRequest, requirePortalAccess } from './assistant-portal-access.js'
import { classes } from './assistant-agenda.js'
import { kanbanRequest, runConfirmation } from './assistant-card-flow.js'
import { assistantQuery } from './assistant-database.js'
import { runChat } from './assistant-runtime.js'
import { isNotesMessage } from './assistant-notes.js'
import { validChatBody, validConfirmationBody } from './assistant-http-contract.js'
import { observed } from './assistant-telemetry.js'
import { traceAssistantChat } from './assistant-tracing.js'

const ttl = 30 * 60 * 1000
const sessionPattern = /^[a-zA-Z0-9_-]{1,80}$/
const response = (body, status = 200) => Response.json(body, { status })

function withCors(result, origin, traceId) {
  const headers = new Headers(result.headers)
  headers.set('Cache-Control', 'no-store')
  headers.set('Vary', 'Origin')
  if (origin) headers.set('Access-Control-Allow-Origin', origin)
  if (traceId) {
    headers.set('X-Request-Id', traceId)
    headers.set('Access-Control-Expose-Headers', 'X-Request-Id')
  }
  return new Response(result.body, { status: result.status, headers })
}

async function dispatch(request, env, traceId, ctx) {
  const startTime = new Date().toISOString()
  const { pathname } = new URL(request.url)
  if (request.method === 'GET' && pathname === '/health') return response({ status: 'ok' })
  if (request.method === 'GET' && pathname === '/ready') {
    const [, , kanban, kanbanAuth, portalAuth] = await Promise.all([
      classes(env),
      assistantQuery(env, 'quota', `SELECT reserva.limite_aplicado FROM tech2d.reservas_mensagens_ia reserva
        CROSS JOIN tech2d.limites_mensagens_ia CROSS JOIN tech2d.uso_diario_assistente
        CROSS JOIN tech2d.uso_contas_assistente CROSS JOIN tech2d.config_assistente LIMIT 0`),
      env.AGENDA_KANBAN.fetch('https://agenda.internal/api/health'),
      kanbanRequest(env, null, 'kanban-destinations'),
      portalAccessRequest(env, null),
    ])
    const configured = Boolean(kanban.ok && kanbanAuth.status === 401 && (!portalAuth || portalAuth.status === 401) && env.GROQ_API_KEYS &&
      env.KANBAN_ORIGIN && env.FIREBASE_WEB_API_KEY)
    await Promise.all([kanban.body?.cancel(), kanbanAuth.body?.cancel(), portalAuth?.body?.cancel()])
    return response({ status: configured ? 'ok' : 'unavailable' }, configured ? 200 : 503)
  }
  const close = /^\/api\/session\/([a-zA-Z0-9_-]{1,80})$/.exec(pathname)
  const isChat = pathname === '/api/chat' && request.method === 'POST'
  const isKanban = pathname === '/api/kanban' && request.method === 'POST'
  const isFeedback = pathname === '/api/feedback' && request.method === 'POST'
  const isClasses = pathname === '/api/classes' && request.method === 'GET'
  const isClose = close && request.method === 'DELETE'
  if (!isChat && !isKanban && !isFeedback && !isClasses && !isClose) return response({ detail: 'Rota não encontrada.' }, 404)
  const account = await observed(traceId, 'firebase', () => verifySession(request, env))
  const authorization = request.headers.get('Authorization')
  if (!isClose) await observed(traceId, 'portal_access', () => requirePortalAccess(env, authorization))
  if (isClasses) return response({ classes: await observed(traceId, 'classes', () => classes(env)) })
  const body = isClose ? {} : await readJson(request, 128 * 1024)
  if (isFeedback) return response({ score: await saveFeedback(env, account.uid, body) })
  if (isChat && !validChatBody(body)) {
    return response({ detail: 'Confira a mensagem e tente novamente.' }, 422)
  }
  // Older portal builds sent a bare “sim” to this endpoint just like a button click.
  if (isKanban && body?.action === 'create' && body.confirmation_source !== 'button') {
    return response({ detail: 'Atualize a página para confirmar este card.', code: 'assistant_client_outdated' }, 409)
  }
  if (isKanban && !validConfirmationBody(body)) return response({ detail: 'Confira os dados do card.' }, 422)
  const id = close?.[1] ?? body.session_id ?? (isChat ? crypto.randomUUID() : '')
  if (typeof id !== 'string' || !sessionPattern.test(id)) return response({ detail: 'Sessão inválida.' }, 422)
  const session = env.CHAT_SESSIONS.idFromName(JSON.stringify([account.uid, id]))
  const stub = env.CHAT_SESSIONS.get(session)
  const result = await stub.fetch('https://session.internal/', {
    method: 'POST',
    body: JSON.stringify({
      action: isClose ? 'close' : isKanban ? 'kanban' : 'chat',
      account, id, body, authorization, traceId,
    }),
  })
  if (isChat && ctx) traceAssistantChat(env, ctx, { result, message: body.message, sessionKey: session.toString(), startTime })
  if (result.ok && (isChat || isKanban)) {
    const data = await result.clone().json()
    const question = isChat ? body.message : body.action === 'cancel' ? 'Cancelar a prévia do Kanban' : 'Confirmar a criação no Kanban'
    try {
      const token = await issueFeedbackToken(env, {
        uid: account.uid, session: session.toString(), requestId: isChat ? body.request_id ?? traceId : traceId,
        question, result: data,
      })
      if (token) return response({ ...data, feedback_token: token })
    } catch {
      console.warn('assistant_feedback_token_unavailable', { traceId })
    }
  }
  return result
}

export default {
  async fetch(request, env, ctx) {
    const traceId = crypto.randomUUID()
    const origin = request.headers.get('Origin')
    const allowed = (env.CHAT_ORIGINS ?? '').split(',').map(value => value.trim())
    if (origin && !allowed.includes(origin)) return withCors(response({ detail: 'Origem não permitida.' }, 403))
    if (request.method === 'OPTIONS') {
      return withCors(new Response(null, { status: 204, headers: {
        'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
        'Access-Control-Allow-Headers': 'Authorization, Content-Type',
      } }), origin)
    }
    try {
      return withCors(await dispatch(request, env, traceId, ctx), origin, traceId)
    } catch (error) {
      const status = error.status || 503
      if (status >= 500) console.error('assistant_request_failed', { traceId, status })
      const detail = status === 401 ? 'Entre novamente na sua conta.'
        : status === 403 && error.code === 'portal-access-check' ? 'Seu acesso ao portal está bloqueado.'
        : status === 429 ? 'Muitas requisições. Aguarde um minuto e tente novamente.'
        : status < 500 ? 'Confira os dados e tente novamente.' : 'O assistente está temporariamente indisponível.'
      const code = status === 429 ? 'rate_limited' : undefined
      return withCors(response({ detail, code }, status), origin, traceId)
    }
  },
}

export class AssistantSession extends DurableObject {
  queue = Promise.resolve()

  fetch(request) {
    const task = this.queue.then(async () => this.handle(await request.json()))
    this.queue = task.catch(() => {})
    return task
  }

  async handle({ action, account, id, body, authorization, traceId }) {
    const storage = this.ctx.storage
    if (action === 'close') {
      await storage.delete('chat')
      return new Response(null, { status: 204 })
    }
    const saved = await storage.get('chat')
    const active = saved && saved.expires > Date.now()
    if (action === 'kanban' && !active) return response({ detail: 'Peça uma nova prévia do card.' }, 404)
    const state = active ? saved.state : {}
    const privateNotes = action === 'chat' && isNotesMessage(body.message, state.notes)
    const privateAdmin = action === 'chat' && isAdminAnalytics(body.message)
    const receipts = active ? saved.receipts ?? {} : {}
    const requestId = action === 'chat' ? body.request_id ?? crypto.randomUUID() : null
    const fingerprint = requestId && await requestFingerprint(body)
    const entry = requestId && Object.hasOwn(receipts, requestId) ? receipts[requestId] : null
    if (entry && entry.fingerprint !== fingerprint) {
      return response({ detail: 'Reenvie a mensagem original ou envie uma nova.', code: 'message_conflict',
        private_notes: privateNotes || entry.result?.private_notes, private_admin: privateAdmin || entry.result?.private_admin }, 409)
    }
    const persist = async () => {
      const expires = Date.now() + ttl
      await storage.put('chat', { state, expires, receipts })
      await storage.setAlarm(expires)
    }
    try {
      const result = action === 'chat'
        ? await runChat(this.env, state, body, account, authorization, persist, {
          traceId, operation: id + ':' + requestId, receipt: entry?.result,
          record: async result => {
            Object.defineProperty(receipts, requestId, {
              value: { fingerprint, result: result.private_admin ? { private_admin: true } : result }, enumerable: true, configurable: true, writable: true,
            })
            const ids = Object.keys(receipts)
            for (const key of ids.slice(0, Math.max(0, ids.length - 8))) delete receipts[key]
            try {
              await persist()
            } catch (error) {
              delete receipts[requestId]
              throw error
            }
          },
        })
        : await observed(traceId, 'kanban_confirmation', () => runConfirmation(this.env, state, body, authorization, persist))
      return response({ session_id: id, ...result })
    } catch (error) {
      const status = error.status || 503
      if (status >= 500) console.error('assistant_operation_failed', { traceId, status })
      return response({ detail: error.status ? error.message : 'Não consegui concluir a operação agora.',
        code: typeof error.code === 'string' && /^[a-z_]+$/.test(error.code) ? error.code : undefined,
        operation: error.operation,
        private_notes: privateNotes || entry?.result?.private_notes, private_admin: privateAdmin || entry?.result?.private_admin,
      }, status)
    } finally {
      await persist()
    }
  }

  alarm() {
    const task = this.queue.then(async () => {
      const saved = await this.ctx.storage.get('chat')
      if (saved && saved.expires <= Date.now()) await this.ctx.storage.delete('chat')
    })
    this.queue = task.catch(() => {})
    return task
  }
}

async function requestFingerprint(body) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(body)))
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
}
