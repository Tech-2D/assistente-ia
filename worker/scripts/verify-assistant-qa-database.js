import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { connect } from './connection.js'
import { reserveQuota } from '../src/assistant-quota.js'
import { requireQaPortalAccess } from './qa-access.js'

const uid = 'assistant-qa-audit-' + randomUUID()
const required = (name, expectedRole) => {
  const value = process.env[name]
  assert.ok(value, `Configure ${name} localmente.`)
  const url = new URL(value)
  assert.ok(url.protocol === 'postgresql:' && url.hostname.endsWith('.neon.tech') && url.pathname === '/qa',
    `${name} deve apontar para o banco qa no Neon.`)
  if (expectedRole) assert.equal(decodeURIComponent(url.username), expectedRole)
  return url
}

async function verify() {
  const owner = required('QA_OWNER_DATABASE_URL')
  const quota = required('QA_QUOTA_DATABASE_URL', 'tech2d_qa_ai_quota')
  const agenda = required('QA_AGENDA_DATABASE_URL', 'tech2d_neon_qa_api')
  for (const url of [quota, agenda]) assert.equal(url.hostname, owner.hostname, 'Use somente o mesmo host de QA.')

  const env = { ASSISTANT_ENV: 'qa', QA_QUOTA_DATABASE_URL: quota.toString(),
    QA_AGENDA_DATABASE_URL: agenda.toString(), DAILY_MESSAGE_LIMIT: '1' }
  const account = { uid }
  const db = await connect(owner.toString())
  try {
    const { rows: [row] } = await db.query('SELECT current_database() AS name')
    assert.equal(row.name, 'qa', 'Esta verificação exige o banco qa.')
    const states = await Promise.allSettled([
      reserveQuota(env, account, 'concurrent-a'),
      reserveQuota(env, account, 'concurrent-b'),
    ])
    assert.equal(states.filter(state => state.status === 'fulfilled').length, 1)
    const rejected = states.find(state => state.status === 'rejected')
    assert.equal(rejected.reason.code, 'chat_busy')
    await states.find(state => state.status === 'fulfilled').value.release()
    console.log('Neon QA: duas conexões concorrentes disputam uma vaga e a liberação devolve a vaga.')

    const unused = await reserveQuota(env, account, 'expired')
    await db.query(`UPDATE tech2d.reservas_mensagens_ia SET expira_em=now()-interval '1 second'
      WHERE firebase_uid=$1 AND operacao='expired'`, [uid])
    const reserved = await reserveQuota(env, account, 'after-expiry')
    assert.deepEqual(await reserved.finalize(), { remaining_messages: 0 })
    assert.deepEqual(await reserved.finalize(), { remaining_messages: 0 })
    assert.equal((await reserveQuota(env, account, 'after-expiry')).completed, true)
    await assert.rejects(unused.finalize(), { code: 'chat_busy' })
    await assert.rejects(reserveQuota(env, account, 'quota-exhausted'), { code: 'daily_quota' })
    const { rows: [{ quantidade }] } = await db.query(
      'SELECT quantidade FROM tech2d.limites_mensagens_ia WHERE firebase_uid=$1', [uid])
    assert.equal(quantidade, 1)
    console.log('Neon QA: reserva vencida não ocupa vaga, reenvio cobra uma vez e a cota esgotada tem código próprio.')

    await requireQaPortalAccess(env, account)
    await db.query(`INSERT INTO tech2d.bloqueios_portal_qa (firebase_uid,expira_em)
      VALUES ($1,now()+interval '20 seconds')`, [uid])
    await assert.rejects(requireQaPortalAccess(env, account), { status: 403, code: 'agenda-access-blocked' })
    await db.query(`UPDATE tech2d.bloqueios_portal_qa SET expira_em=now()-interval '1 second'
      WHERE firebase_uid=$1`, [uid])
    await requireQaPortalAccess(env, account)
    console.log('Neon QA: a role real do portal respeita um bloqueio ativo e permite acesso após a expiração.')
  } finally {
    try {
      const { rows: [row] } = await db.query('SELECT current_database() AS name')
      if (row.name === 'qa') {
        await db.query('DELETE FROM tech2d.bloqueios_portal_qa WHERE firebase_uid=$1', [uid])
        await db.query('DELETE FROM tech2d.reservas_mensagens_ia WHERE firebase_uid=$1', [uid])
        await db.query('DELETE FROM tech2d.limites_mensagens_ia WHERE firebase_uid=$1', [uid])
      }
    } finally {
      await db.end()
    }
  }
}

try {
  await verify()
} catch (error) {
  const code = /^[\w-]{1,60}$/.test(error.code ?? '') ? error.code : error.name
  console.error('Verificação de QA interrompida [' + code + ']. Consulte os pré-requisitos do runbook.')
  process.exitCode = 1
}
