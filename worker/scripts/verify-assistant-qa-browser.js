import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { connect } from './connection.js'

const portal = new URL(process.env.QA_BROWSER_PORTAL || 'http://127.0.0.1:5174')
assert.ok(portal.protocol === 'http:' && portal.hostname === '127.0.0.1' &&
  ['5173', '5174'].includes(portal.port) && ['/', '/web/'].includes(portal.pathname),
  'A jornada exige um portal de QA local na raiz ou em /web/.')
const assistant = 'https://tech-2d-assistente-qa.tech-2d-auth-email.workers.dev'
const agenda = 'https://tech-2d-agenda-qa.tech-2d-auth-email.workers.dev'
const teacherName = process.env.QA_TEACHER_NAME
const teacherExpected = teacherName ? new RegExp(RegExp.escape(teacherName), 'i') : undefined
const teacherTypo = process.env.QA_TEACHER_TYPO
const teacherAlias = process.env.QA_TEACHER_ALIAS
const timeout = 90_000
const email = process.env.QA_BROWSER_EMAIL
const password = process.env.QA_BROWSER_PASSWORD
const benchmark = process.argv.includes('--benchmark')
const verifyAccess = process.argv.includes('--access')
const verifyUnlimited = process.argv.includes('--unlimited')
let stage = 'configuração'

async function checkAccountAccess(page, identity) {
  assert.match(email, /^assistant-qa-[a-f0-9]+@example\.invalid$/)
  const uid = identity.localId
  assert.match(uid, /^[a-zA-Z0-9_-]{12,128}$/)
  const target = new URL(process.env.QA_OWNER_DATABASE_URL)
  assert.ok(target.hostname.endsWith('.neon.tech') && target.pathname === '/qa')
  const db = await connect(target.href)
  let testDatabase = false
  const sessionId = randomUUID()
  const chat = requestId => page.evaluate(async ({ endpoint, token, sessionId, requestId }) => {
    const response = await fetch(endpoint + '/api/chat', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: 'oq vc faz', session_id: sessionId, request_id: requestId }),
    })
    return [response.status, await response.json()]
  }, { endpoint: assistant, token: identity.idToken, sessionId, requestId: requestId ?? randomUUID() })
  try {
    testDatabase = (await db.query('SELECT current_database() AS name')).rows[0].name === 'qa'
    assert.ok(testDatabase)
    await db.query(`INSERT INTO tech2d.limites_mensagens_ia (firebase_uid,data_uso,quantidade)
      VALUES ($1,(now() AT TIME ZONE 'America/Sao_Paulo')::date,$2)
      ON CONFLICT (firebase_uid) DO UPDATE SET data_uso=excluded.data_uso,quantidade=excluded.quantidade`,
    [uid, verifyUnlimited ? 20 : 19])
    if (verifyUnlimited) {
      const [status, result] = await chat()
      assert.equal(status, 200)
      assert.equal(result.unlimited_messages, true)
      const { rows: [row] } = await db.query('SELECT quantidade FROM tech2d.limites_mensagens_ia WHERE firebase_uid=$1', [uid])
      assert.equal(row.quantidade, 20)
      console.log('QA web autenticado: a conta isenta por UID respondeu com a cota comum já esgotada e não foi debitada.')
      return
    }
    const id = randomUUID()
    const [status, result] = await chat(id)
    assert.equal(status, 200)
    assert.equal(result.remaining_messages, 0)
    const [replayStatus, replay] = await chat(id)
    assert.equal(replayStatus, 200)
    assert.equal(replay.answer, result.answer)
    assert.equal(replay.remaining_messages, 0)
    const [exhaustedStatus, exhausted] = await chat()
    assert.equal(exhaustedStatus, 429)
    assert.equal(exhausted.code, 'daily_quota')
    console.log('QA web autenticado: 20ª mensagem passou, o reenvio preservou o resultado e a 21ª recebeu 429 daily_quota.')

    await db.query(`INSERT INTO tech2d.bloqueios_portal_qa (firebase_uid,expira_em)
      VALUES ($1,now()+interval '5 minutes') ON CONFLICT (firebase_uid) DO UPDATE SET expira_em=excluded.expira_em`, [uid])
    const [blocked, denial] = await chat()
    assert.equal(blocked, 403)
    assert.match(denial.detail, /bloqueado/)
    await db.query('DELETE FROM tech2d.bloqueios_portal_qa WHERE firebase_uid=$1', [uid])
    const [allowed, limited] = await chat()
    assert.equal(allowed, 429)
    assert.equal(limited.code, 'daily_quota')
    console.log('QA web autenticado: bloqueio ativo retornou 403 antes da cota. Remover o bloqueio restaurou a aplicação da cota.')
  } finally {
    try {
      if (testDatabase) {
        await db.query('DELETE FROM tech2d.bloqueios_portal_qa WHERE firebase_uid=$1', [uid])
        await db.query('DELETE FROM tech2d.reservas_mensagens_ia WHERE firebase_uid=$1', [uid])
        await db.query('DELETE FROM tech2d.limites_mensagens_ia WHERE firebase_uid=$1', [uid])
      }
    } finally {
      await db.end()
    }
  }
}

async function verify() {
  assert.ok(email && password, 'Configure uma conta controlada.')
  if (!verifyAccess && !verifyUnlimited) {
    assert.ok(teacherExpected, 'Configure QA_TEACHER_NAME com um professor da grade de QA.')
    if (!benchmark) assert.ok(teacherTypo && teacherAlias, 'Configure QA_TEACHER_TYPO e QA_TEACHER_ALIAS para o teste de correção.')
  }
  const { chromium } = await import(process.env.QA_PLAYWRIGHT_MODULE || 'playwright-core')
  const browser = await chromium.launch({ headless: true, channel: process.env.QA_BROWSER_CHANNEL || 'msedge' })
  try {
    const page = await browser.newPage()
    page.setDefaultTimeout(timeout)
    // Never send audit questions or card writes to any production Worker.
    await page.route('https://*.workers.dev/**', route => {
      return [assistant, agenda].includes(new URL(route.request().url()).origin) ? route.continue() : route.abort()
    })
    await page.route('**/tech2d-api/**', route => route.abort())
    await page.addInitScript(() => localStorage.setItem('agenda:turma', '2° TECH D'))

    stage = 'login Firebase'
    const loaded = await page.goto(new URL('assinatura/', portal).href)
    assert.equal(loaded?.status(), 200)
    await page.getByRole('heading', { name: 'Entre na sua conta', exact: true }).waitFor()
    const gate = await page.request.get(new URL('/tech2d-qa-api/api/session/access', portal).href)
    assert.equal(gate.status(), 401)
    await page.getByLabel('E-mail', { exact: true }).fill(email)
    await page.getByLabel('Senha', { exact: true }).fill(password)
    const [signed] = await Promise.all([
      page.waitForResponse(response => response.request().method() === 'POST' &&
        new URL(response.url()).pathname.endsWith('/accounts:signInWithPassword'), { timeout }),
      page.getByRole('button', { name: 'Entrar', exact: true }).click(),
    ])
    assert.equal(signed.status(), 200)
    const identity = await signed.json()
    assert.ok(identity.localId && identity.idToken)
    if (!benchmark && !verifyAccess && !verifyUnlimited) {
      stage = 'Assistente no painel administrativo'
      await page.getByRole('button', { name: 'Assistente', exact: true }).waitFor()
      const admin = await page.goto(new URL('admin/', portal).href)
      assert.equal(admin?.status(), 200)
    }
    await page.getByRole('button', { name: 'Assistente', exact: true }).click()
    if (verifyAccess || verifyUnlimited) {
      stage = 'cota e autorização no Worker de QA'
      await checkAccountAccess(page, identity)
      return
    }
    const chat = page.getByRole('region', { name: 'Assistente', exact: true })
    const transcript = chat.getByRole('log')
    const compose = chat.getByRole('textbox', { name: 'Sua mensagem' })

    async function exchangeFrom(click) {
      const started = performance.now()
      const [exchange] = await Promise.all([
        page.waitForResponse(response => response.url() === assistant + '/api/chat' &&
          response.request().method() === 'POST', { timeout }),
        click(),
      ])
      const result = await exchange.json()
      const elapsedMs = Math.round(performance.now() - started)
      await chat.getByRole('status').waitFor({ state: 'hidden' })
      return { status: exchange.status(), elapsedMs, traceId: exchange.headers()['x-request-id'],
        sent: exchange.request().postDataJSON(), result }
    }
    async function send(message) {
      await compose.fill(message)
      return exchangeFrom(() => chat.getByRole('button', { name: 'Enviar', exact: true }).click())
    }

    const authorization = { Authorization: 'Bearer ' + identity.idToken }
    async function workspace() {
      const response = await page.request.post(new URL('/tech2d-qa-api/api/data', portal).href, {
        headers: authorization, data: { action: 'get', path: 'personalKanban/' + identity.localId },
      })
      assert.equal(response.status(), 200)
      return (await response.json()).document?.data
    }
    async function check(message, pattern) {
      let exchange = await send(message)
      if (exchange.status >= 500) {
        const attempted = exchange
        const failureCode = /^[a-z_]+$/.test(attempted.result.code ?? '') ? attempted.result.code : undefined
        console.log('QA web: erro transitório, reenvio único.', { stage, status: attempted.status, code: failureCode, traceId: attempted.traceId })
        const quotaBefore = chat.locator('.agenda-assistant-quota')
        const usedBefore = await quotaBefore.count() ? await quotaBefore.innerText() : null
        exchange = await exchangeFrom(() => chat.getByRole('button', { name: 'Reenviar mensagem', exact: true }).click())
        assert.equal(exchange.sent.request_id, attempted.sent.request_id)
        if (usedBefore) {
          const available = /^(\d+) mensagens restantes hoje$/.exec(usedBefore)
          if (available) assert.equal(exchange.result.remaining_messages, Number(available[1]) - 1)
        }
      }
      if (exchange.status !== 200 || !pattern.test(exchange.result.answer ?? '')) {
        console.error('Resposta inesperada em QA.', { stage, status: exchange.status, traceId: exchange.traceId })
      }
      assert.equal(exchange.status, 200)
      assert.match(exchange.result.answer, pattern)
      return exchange
    }

    if (benchmark) {
      const cases = {
        ajuda: ['oq vc faz', /Agenda/],
        agenda: ['Qual minha última prova?', /(?:última prova|provas anteriores)/i],
        professor: ['cadê ' + teacherName, teacherExpected],
      }
      for (const [flow, [message, expected]] of Object.entries(cases)) {
        stage = 'medição: ' + flow
        for (let sample = 1; sample <= 3; sample++) {
          const result = await send(message)
          console.log(JSON.stringify({ flow, sample, status: result.status, elapsedMs: result.elapsedMs,
            traceId: result.traceId, answerMatches: expected.test(result.result.answer ?? '') }))
        }
      }
      return
    }

    stage = 'Agenda e grade'
    await check('Qual minha última prova?', /prova/i)
    await check('Qual a próxima prova?', /prova/i)
    await check('cadê ' + teacherName, teacherExpected)
    console.log('QA web autenticado: Agenda e grade responderam.')

    stage = 'prévia e contexto'
    const fixtures = await workspace()
    assert.ok(fixtures?.boards?.some(board => board.columns?.length), 'A conta precisa de um quadro em QA.')
    const board = fixtures.boards.find(board => board.columns?.length)
    const count = async () => (await workspace()).boards.flatMap(item => item.tasks).length
    const initialCount = await count()
    const marker = 'Auditoria QA ' + randomUUID().slice(0, 8)
    console.log('Prefixo dos cards de teste:', marker)

    async function prepare(title) {
      await check('Crie um card avulso para revisar minhas anotações.', /prévia/i)
      await chat.getByText('Prévia do card', { exact: true }).click()
      const editor = chat.locator('details[open]').filter({ hasText: 'Prévia do card' })
      await editor.getByLabel('Quadro').selectOption(board.id)
      await editor.getByLabel('Coluna').selectOption(board.columns[0].id)
      await editor.getByLabel('Título').fill(title)
      return editor
    }

    await prepare(marker + ' texto')
    await check('cadê ' + teacherTypo, new RegExp('Você quis dizer.*' + RegExp.escape(teacherAlias), 'i'))
    await check('sim', new RegExp(RegExp.escape(teacherAlias), 'i'))
    assert.equal(await count(), initialCount)
    assert.equal(await transcript.getByText('Card criado no Kanban.', { exact: true }).count(), 0)

    stage = 'criação e reenvio'
    const created = await check('cria o card', /Card criado/)
    assert.equal(created.result.kanban?.task?.title, marker + ' texto')
    const replay = await page.request.post(assistant + '/api/chat', {
      headers: { ...authorization, Origin: portal.origin }, data: created.sent,
    })
    assert.equal(replay.status(), 200)
    const recovered = await replay.json()
    assert.equal(recovered.kanban?.task?.id, created.result.kanban.task.id)
    assert.equal(recovered.remaining_messages, created.result.remaining_messages)
    assert.equal(await count(), initialCount + 1)

    stage = 'prévia antes do botão'
    const editor = await prepare(marker + ' botão')
    stage = 'confirmação por botão'
    const [button] = await Promise.all([
      page.waitForResponse(response => response.url() === assistant + '/api/kanban' &&
        response.request().method() === 'POST', { timeout }),
      editor.getByRole('button', { name: 'Criar card', exact: true }).click(),
    ])
    assert.equal(button.status(), 200)
    assert.equal((await button.json()).kanban?.task?.title, marker + ' botão')
    const cards = (await workspace()).boards.flatMap(item => item.tasks)
    assert.equal(cards.filter(card => card.title?.startsWith(marker)).length, 2)
    console.log('QA web autenticado: "sim" não criou card, texto e botão gravaram dois títulos distintos, reenvio não duplicou.')

    stage = '429 transitório no navegador'
    const ceiling = await chat.locator('.agenda-assistant-quota').innerText()
    assert.match(ceiling, /mensagens restantes hoje/)
    const intercept = async route => {
      if (route.request().method() !== 'POST') return route.continue()
      return route.fulfill({ status: 429, headers: { 'Access-Control-Allow-Origin': portal.origin },
        json: { detail: 'Tente novamente em instantes.', code: 'rate_limited' } })
    }
    await page.route(assistant + '/api/chat', intercept)
    const failed = await send('oq vc faz')
    assert.equal(failed.status, 429)
    assert.equal(await chat.locator('.agenda-assistant-quota').innerText(), ceiling)
    await page.unroute(assistant + '/api/chat', intercept)
    const [retry] = await Promise.all([
      page.waitForResponse(response => response.url() === assistant + '/api/chat' &&
        response.request().method() === 'POST', { timeout }),
      chat.getByRole('button', { name: 'Reenviar mensagem' }).click(),
    ])
    assert.equal(retry.status(), 200)
    assert.equal(retry.request().postDataJSON().request_id, failed.sent.request_id)
    console.log('QA web autenticado: 429 simulado manteve o saldo e o reenvio usou o mesmo ID.')

    stage = 'navegação do painel administrativo para o Kanban'
    const kanbanLink = chat.getByRole('link', { name: 'Ver no Kanban', exact: true }).last()
    const kanbanUrl = new URL('#kanban', portal).href
    assert.equal(new URL(await kanbanLink.getAttribute('href'), page.url()).href, kanbanUrl)
    await Promise.all([page.waitForURL(kanbanUrl), kanbanLink.click()])
    console.log(`QA web autenticado: o link do painel abriu ${new URL(kanbanUrl).pathname}#kanban.`)
  } finally {
    await browser.close()
  }
}

if (!email || !password) {
  console.error('Configure QA_BROWSER_EMAIL e QA_BROWSER_PASSWORD em um arquivo local de ambiente.')
  process.exitCode = 1
} else {
  try {
    await verify()
  } catch (error) {
    console.error(`Jornada QA interrompida em ${stage} [${error.name}]. Consulte os pré-requisitos do runbook.`)
    process.exitCode = 1
  }
}
