export function portalAccessRequest(env, authorization) {
  const headers = new Headers({ Origin: env.KANBAN_ORIGIN })
  if (authorization) headers.set('Authorization', authorization)
  return env.AGENDA_KANBAN.fetch(new Request('https://agenda.internal/api/session/access', {
    headers, redirect: 'manual', signal: AbortSignal.timeout(8000),
  }))
}

export async function requirePortalAccess(env, authorization) {
  const result = await portalAccessRequest(env, authorization)
  await result.body?.cancel()
  if (result.status === 204) return
  const status = [401, 403, 429].includes(result.status) ? result.status : 503
  throw Object.assign(new Error('Portal access check failed'), { status, code: 'portal-access-check' })
}
