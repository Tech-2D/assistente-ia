import { fail } from './assistant-common.js'
import { withAssistantDatabase } from './assistant-database.js'
import { defaultDailyLimit } from './assistant-usage.js'

const localDay = "(now() AT TIME ZONE 'America/Sao_Paulo')::date"
const quotaExceeded = () => fail(429, 'Você atingiu o limite diário de mensagens.', 'daily_quota')
const busy = () => fail(429, 'Já há mensagens sendo processadas. Aguarde um instante e tente novamente.', 'chat_busy')

function quotaTransaction(env, uid, operation) {
  return withAssistantDatabase(env, 'quota', async db => {
    await db.query('BEGIN')
    try {
      await db.query("SELECT pg_advisory_xact_lock(hashtext('assistant-quota:' || $1))", [uid])
      const result = await operation(db)
      await db.query('COMMIT')
      return result
    } catch (error) {
      await db.query('ROLLBACK').catch(() => {})
      throw error
    }
  })
}

const parseList = value => (value ?? '').split(',').map(entry => entry.trim()).filter(Boolean)

function recordUsage(db, uid, day) {
  return db.query(`WITH total AS (
    INSERT INTO tech2d.uso_diario_assistente (dia,mensagens)
    VALUES ($1::date,1) ON CONFLICT (dia) DO UPDATE SET mensagens=uso_diario_assistente.mensagens + 1
  ) INSERT INTO tech2d.uso_contas_assistente (dia,firebase_uid,mensagens)
    VALUES ($1::date,$2,1) ON CONFLICT (dia,firebase_uid)
    DO UPDATE SET mensagens=uso_contas_assistente.mensagens + 1`, [day, uid])
}

export async function reserveQuota(env, account, operation) {
  const uid = account.uid
  const uids = parseList(env.UNLIMITED_LIMIT_UIDS)
  const legacy = env.UNLIMITED_LIMIT_UIDS === undefined &&
    parseList(env.UNLIMITED_LIMIT_EMAILS).some(email => email.toLowerCase() === account.email?.trim().toLowerCase())
  if (uids.includes(uid) || legacy) return {
    completed: false,
    finalize: () => quotaTransaction(env, uid, async db => {
      const { rows: [receipt] } = await db.query(`INSERT INTO tech2d.reservas_mensagens_ia
        (firebase_uid,operacao,data_uso,expira_em,saldo_final)
        VALUES ($1,$2,${localDay},now(),0) ON CONFLICT DO NOTHING RETURNING data_uso::text AS day`, [uid, operation])
      if (receipt) await recordUsage(db, uid, receipt.day)
      await db.query(`DELETE FROM tech2d.reservas_mensagens_ia WHERE firebase_uid=$1 AND data_uso < ${localDay} - 1`, [uid])
      return { unlimited_messages: true }
    }),
    release: async () => {},
  }

  const fallback = Number(env.DAILY_MESSAGE_LIMIT ?? defaultDailyLimit)
  if (!Number.isSafeInteger(fallback) || fallback < 1) throw fail(503, 'Não consegui verificar sua cota agora.', 'quota_unavailable')

  const reservation = await quotaTransaction(env, uid, async db => {
    await db.query(`DELETE FROM tech2d.reservas_mensagens_ia WHERE firebase_uid=$1
      AND (data_uso < ${localDay} - 1 OR (saldo_final IS NULL AND expira_em <= now() AND operacao <> $2))`, [uid, operation])
    const { rows: [existing] } = await db.query(`
      SELECT data_uso::text AS day, saldo_final AS balance, expira_em > now() AS active
      FROM tech2d.reservas_mensagens_ia WHERE firebase_uid=$1 AND operacao=$2
    `, [uid, operation])
    if (existing?.balance != null || existing?.active) return existing
    const { rows: [usage] } = await db.query(`
      SELECT ${localDay}::text AS day,
        COALESCE((SELECT limite_diario FROM tech2d.config_assistente WHERE id=1), $2::int) AS limit,
        COALESCE((SELECT quantidade FROM tech2d.limites_mensagens_ia
          WHERE firebase_uid=$1 AND data_uso=${localDay}),0) AS used,
        (SELECT count(*)::int FROM tech2d.reservas_mensagens_ia
          WHERE firebase_uid=$1 AND data_uso=${localDay} AND saldo_final IS NULL
            AND expira_em > now()) AS reserved
    `, [uid, fallback])
    const { limit } = usage
    if (usage.used >= limit) throw quotaExceeded()
    if (usage.used + usage.reserved >= limit) throw busy()
    await db.query(`INSERT INTO tech2d.reservas_mensagens_ia
      (firebase_uid, operacao, data_uso, expira_em, limite_aplicado)
      VALUES ($1,$2,$3::date,now() + interval '2 minutes',$4)
      ON CONFLICT (firebase_uid, operacao) DO UPDATE
      SET data_uso=EXCLUDED.data_uso, expira_em=EXCLUDED.expira_em, limite_aplicado=EXCLUDED.limite_aplicado`, [uid, operation, usage.day, limit])
    return { day: usage.day, balance: null }
  })

  return {
    completed: reservation.balance != null,
    finalize: () => quotaTransaction(env, uid, async db => {
      const { rows: [row] } = await db.query(`SELECT saldo_final AS balance, data_uso::text AS day, limite_aplicado AS limit
        FROM tech2d.reservas_mensagens_ia WHERE firebase_uid=$1 AND operacao=$2`, [uid, operation])
      if (!row) throw busy()
      if (row.balance != null) return { remaining_messages: row.balance }
      const limit = row.limit ?? fallback
      const { rows: [count] } = await db.query(`INSERT INTO tech2d.limites_mensagens_ia AS usage
        (firebase_uid,data_uso,quantidade) VALUES ($1,$2::date,1)
        ON CONFLICT (firebase_uid) DO UPDATE SET
          data_uso=EXCLUDED.data_uso,
          quantidade=CASE WHEN usage.data_uso=EXCLUDED.data_uso THEN usage.quantidade + 1 ELSE 1 END
        WHERE usage.data_uso < EXCLUDED.data_uso OR
          (usage.data_uso=EXCLUDED.data_uso AND usage.quantidade < $3)
        RETURNING quantidade`, [uid, row.day, limit])
      let balance = count ? limit - count.quantidade : 0
      if (!count) {
        const { rows: [current] } = await db.query(`SELECT data_uso::text AS day, quantidade
          FROM tech2d.limites_mensagens_ia WHERE firebase_uid=$1`, [uid])
        if (current?.day === row.day) throw quotaExceeded()
        // A request started yesterday may finish after the account has used today's quota.
        const { rows: [usage] } = await db.query(`SELECT
          COALESCE((SELECT quantidade FROM tech2d.limites_mensagens_ia
            WHERE firebase_uid=$1 AND data_uso=${localDay}),0) AS used`, [uid])
        balance = Math.max(0, limit - usage.used)
      }
      await db.query(`UPDATE tech2d.reservas_mensagens_ia SET saldo_final=$3
        WHERE firebase_uid=$1 AND operacao=$2`, [uid, operation, balance])
      await recordUsage(db, uid, row.day)
      return { remaining_messages: balance }
    }),
    release: () => quotaTransaction(env, uid, db => db.query(`DELETE FROM tech2d.reservas_mensagens_ia
      WHERE firebase_uid=$1 AND operacao=$2 AND saldo_final IS NULL`, [uid, operation])),
  }
}
