export function trace(traceId, stage, started, outcome, tags = {}) {
  if (!traceId) return
  console.log('assistant_stage', { traceId, stage, outcome, elapsedMs: Date.now() - started, ...tags })
}

export async function observed(traceId, stage, fn) {
  const started = Date.now()
  try {
    const result = await fn()
    trace(traceId, stage, started, 'ok')
    return result
  } catch (error) {
    trace(traceId, stage, started, 'failed', { status: Number(error?.status) || 503 })
    throw error
  }
}
