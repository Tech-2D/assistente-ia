import { Client } from '@neondatabase/serverless'

export async function connectQa(connectionString, expected) {
  return connectAssistantDatabase(connectionString, 'qa', expected)
}

async function connectAssistantDatabase(connectionString, database, expected) {
  const uri = new URL(connectionString)
  if (uri.protocol !== 'postgresql:' || !uri.hostname.endsWith('.neon.tech') ||
      uri.pathname !== '/' + database || decodeURIComponent(uri.username) !== expected) {
    throw new Error('Invalid assistant database configuration')
  }
  const db = new Client({
    connectionString: uri.toString(),
    connectionTimeoutMillis: 6000, statement_timeout: 8000, query_timeout: 9000,
  })
  try {
    await db.connect()
    return db
  } catch (error) {
    await db.end().catch(() => {})
    throw error
  }
}

export async function withAssistantDatabase(env, purpose, operation) {
  const quota = purpose === 'quota'
  let db
  if (env.ASSISTANT_ENV === 'production') {
    db = await connectAssistantDatabase(
      quota ? env.PROD_QUOTA_DATABASE_URL : env.PROD_DATABASE_URL, 'neondb',
      quota ? 'tech2d_prod_ai_quota' : 'tech2d_prod_ai_reader',
    )
  } else if (env.ASSISTANT_ENV === 'qa') {
    db = await connectQa(
      quota ? env.QA_QUOTA_DATABASE_URL : env.QA_DATABASE_URL,
      quota ? 'tech2d_qa_ai_quota' : 'tech2d_neon_qa_assistant',
    )
  } else {
    throw new Error('Assistant environment not configured')
  }
  try {
    return await operation(db)
  } finally {
    await db.end().catch(() => {})
  }
}

export function assistantQuery(env, purpose, query, values = []) {
  return withAssistantDatabase(env, purpose, async db => (await db.query(query, values)).rows)
}

export function withAssistantReader(env, operation) {
  return withAssistantDatabase(env, 'read', db =>
    operation(async (query, values = []) => (await db.query(query, values)).rows))
}
