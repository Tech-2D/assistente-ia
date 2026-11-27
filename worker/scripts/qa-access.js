import { connectQa } from '../src/assistant-database.js'
const validUid = uid => typeof uid === 'string' && uid.length > 0 && uid.length <= 128 && !/[\x00-\x1f]/.test(uid)

export async function requireQaPortalAccess(env, account, connect = connectQa) {
  if (!validUid(account?.uid)) throw Object.assign(Error('Entre novamente na sua conta.'), { status: 401 })
  const db = await connect(env.QA_AGENDA_DATABASE_URL, 'tech2d_neon_qa_api')
  try {
    const result = await db.query(`SELECT 1 FROM tech2d.bloqueios_portal_qa
      WHERE firebase_uid=$1 AND expira_em>now()`, [account.uid])
    if (result.rows.length) {
      throw Object.assign(Error('Seu acesso ao portal está bloqueado.'), {
        status: 403, code: 'agenda-access-blocked',
      })
    }
  } finally {
    await db.end().catch(() => {})
  }
}
