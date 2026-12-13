import { EncryptJWT, jwtDecrypt } from 'jose'
import { fail } from './assistant-common.js'
import { isAdminAnalytics } from './assistant-admin-analytics.js'
import { mentionsPrivateGrade } from './assistant-notes.js'
import { langsmithEndpoint, langsmithSettings, redactTraceText } from './assistant-tracing.js'

const issuer = 'd2-feedback'
const metric = 'd2_satisfacao'
const encode = new TextEncoder()
const digest = async value => new Uint8Array(await crypto.subtle.digest('SHA-256', encode.encode(value)))
const encryptionKey = settings => digest(issuer + ':' + settings.key)
const unavailable = () => fail(503, 'Não foi possível salvar sua avaliação agora.')

async function stableId(...parts) {
  const bytes = (await digest(JSON.stringify(parts))).subarray(0, 16)
  bytes[6] = (bytes[6] & 0x0f) | 0x80
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-')
}

export async function issueFeedbackToken(env, { uid, session, requestId, question, result }) {
  const settings = langsmithSettings(env)
  if (!settings || typeof result.answer !== 'string' || !result.answer.trim()) return undefined
  const operation = result.private_admin || isAdminAnalytics(question) ? 'admin_analytics'
    : result.private_notes || result.notes_operation || mentionsPrivateGrade(question) ? 'notes' : undefined
  const id = await stableId(settings.project, session, requestId)
  return new EncryptJWT({
    id, operation, question: operation ? undefined : redactTraceText(question),
    answer: operation ? undefined : redactTraceText(result.answer, 8000),
  }).setProtectedHeader({ alg: 'dir', enc: 'A256GCM' })
    .setIssuer(issuer).setAudience(settings.project).setSubject(uid).setIssuedAt().setExpirationTime('1d')
    .encrypt(await encryptionKey(settings))
}

export async function saveFeedback(env, uid, body) {
  if (!body || typeof body.token !== 'string' || body.token.length > 64000 || ![0, 1].includes(body.score)) {
    throw fail(422, 'Confira os dados da avaliação.')
  }
  const settings = langsmithSettings(env)
  if (!settings) throw unavailable()
  let rating
  try {
    const { payload } = await jwtDecrypt(body.token, await encryptionKey(settings), {
      issuer, audience: settings.project, subject: uid, requiredClaims: ['iat', 'exp'],
      keyManagementAlgorithms: ['dir'], contentEncryptionAlgorithms: ['A256GCM'],
    })
    rating = payload
  } catch {
    throw fail(403, 'Esta avaliação não está disponível para a sua conta.')
  }

  const at = new Date(rating.iat * 1000).toISOString()
  const feedbackId = await stableId(metric, rating.id)
  const send = (path, method, value) => fetch(langsmithEndpoint + path, {
    method, headers: settings.headers, body: value === undefined ? undefined : JSON.stringify(value),
    redirect: 'manual', signal: AbortSignal.timeout(5000),
  })
  const run = await send('/runs', 'POST', {
    id: rating.id, trace_id: rating.id, session_id: settings.project, name: 'D2 / avaliação', run_type: 'chain',
    start_time: at, end_time: at,
    inputs: { pergunta: rating.question }, outputs: { resposta: rating.answer },
    tags: ['d2-avaliacao'],
    extra: { metadata: { operation: rating.operation, environment: env.ASSISTANT_ENV } },
  })
  await run.body?.cancel()
  if (!run.ok && run.status !== 409) throw unavailable()

  const vote = {
    id: feedbackId, run_id: rating.id, trace_id: rating.id, session_id: settings.project, key: metric, score: body.score,
    feedback_source: { type: 'api', metadata: {} },
  }
  const feedback = await send('/feedback', 'POST', vote)
  await feedback.body?.cancel()
  if (feedback.ok) return body.score
  if (feedback.status === 409) {
    const existing = await send('/feedback/' + feedbackId, 'GET')
    const saved = existing.ok ? await existing.json() : null
    if (saved?.run_id === rating.id && [0, 1].includes(saved.score)) return saved.score
    if (!existing.ok) await existing.body?.cancel()
  }
  throw unavailable()
}
