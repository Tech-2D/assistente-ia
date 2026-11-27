import assert from 'node:assert/strict'
import test from 'node:test'
import { PGlite } from '@electric-sql/pglite'

// The previous quota path remains available for compatibility tests.
const acceptAssistantMessage = `
  WITH day AS (SELECT (now() AT TIME ZONE 'America/Sao_Paulo')::date AS date),
  quota AS (
    INSERT INTO tech2d.limites_mensagens_ia AS usage (firebase_uid, data_uso, quantidade)
    SELECT $1, date, 1 FROM day WHERE NOT $3::boolean
    ON CONFLICT (firebase_uid) DO UPDATE SET data_uso = EXCLUDED.data_uso,
      quantidade = CASE WHEN usage.data_uso = EXCLUDED.data_uso THEN usage.quantidade + 1 ELSE 1 END
    WHERE usage.data_uso <> EXCLUDED.data_uso OR usage.quantidade < $2
    RETURNING quantidade
  ), counted AS (
    INSERT INTO tech2d.uso_diario_assistente AS usage (dia, mensagens)
    SELECT date, 1 FROM day WHERE $3 OR EXISTS (SELECT 1 FROM quota)
    ON CONFLICT (dia) DO UPDATE SET mensagens = usage.mensagens + 1
    RETURNING dia
  )
  SELECT (SELECT quantidade FROM quota) AS quantidade FROM counted
`

test('legacy quota expression counts accepted and exempt messages', async () => {
  const db = new PGlite()
  try {
    await db.exec(`CREATE SCHEMA tech2d;
      CREATE TABLE tech2d.limites_mensagens_ia (firebase_uid text PRIMARY KEY, data_uso date, quantidade int);
      CREATE TABLE tech2d.uso_diario_assistente (dia date PRIMARY KEY, mensagens int);`)
    await db.query("INSERT INTO tech2d.limites_mensagens_ia VALUES ('assistant-student', '2000-01-01', 20)")
    const consume = async (uid, limit, unlimited) => (await db.query(acceptAssistantMessage, [uid, limit, unlimited])).rows
    assert.deepEqual(await consume('assistant-student', 2, false), [{ quantidade: 1 }])
    assert.deepEqual(await consume('assistant-student', 2, false), [{ quantidade: 2 }])
    assert.deepEqual(await consume('assistant-student', 2, false), [])
    assert.deepEqual(await consume('exempt', null, true), [{ quantidade: null }])
    assert.deepEqual((await db.query("SELECT mensagens FROM tech2d.uso_diario_assistente WHERE dia=(now() AT TIME ZONE 'America/Sao_Paulo')::date")).rows, [{ mensagens: 3 }])
    assert.deepEqual((await db.query("SELECT 1 FROM tech2d.limites_mensagens_ia WHERE firebase_uid='exempt'")).rows, [])
  } finally { await db.close() }
})
