import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { PGlite } from '@electric-sql/pglite'

const apiCheckout = process.env.D2_AGENDA_API_CHECKOUT
const apiModule = file => pathToFileURL(resolve(apiCheckout, file)).href
const db = new PGlite()
const providerResponses = []
const calls = []
globalThis.auditDatabase = db
globalThis.auditConnection = Promise.resolve()
globalThis.auditReaderConnections = 0
const neonMock = 'data:text/javascript,' + encodeURIComponent(
  `export class Client {
    constructor(options) {
      if (new URL(options.connectionString).username === 'tech2d_prod_ai_reader') globalThis.auditReaderConnections++
    }
    async connect() {
      const prior = globalThis.auditConnection
      globalThis.auditConnection = new Promise(resolve => { this.release = resolve })
      await prior
    }
    async end() { this.release() }
    query(...args) { return globalThis.auditDatabase.query(...args) }
  }`,
)
const workerMock = 'data:text/javascript,' + encodeURIComponent(
  'export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env } }',
)
registerHooks({ resolve(specifier, context, next) {
  if (specifier === '@neondatabase/serverless') return { url: neonMock, shortCircuit: true }
  if (specifier === 'cloudflare:workers') return { url: workerMock, shortCircuit: true }
  return next(specifier, context)
} })

const { default: worker, AssistantSession } = await import('../src/assistant-worker.js')
const { runChat } = await import('../src/assistant-runtime.js')
const { runConfirmation } = await import('../src/assistant-card-flow.js')
const { requirePortalAccess } = await import('../src/assistant-portal-access.js')
const { reserveQuota } = await import('../src/assistant-quota.js')
const { validChatBody } = await import('../src/assistant-http-contract.js')
const { requireQaPortalAccess } = await import('./qa-access.js')

await db.exec([
  'CREATE SCHEMA tech2d',
  'CREATE TABLE tech2d.assistant_class_catalog (id text)',
  'CREATE TABLE tech2d.limites_mensagens_ia (firebase_uid text primary key, data_uso date, quantidade integer)',
  'CREATE TABLE tech2d.uso_diario_assistente (dia date primary key, mensagens integer not null)',
  'CREATE TABLE tech2d.reservas_mensagens_ia (firebase_uid text, operacao text, data_uso date, expira_em timestamptz, saldo_final integer, PRIMARY KEY (firebase_uid, operacao))',
  'CREATE TABLE tech2d.professores (id_professor integer primary key, nome text)',
  'CREATE TABLE tech2d.apelidos_professores (id_professor integer, apelido text)',
  'CREATE TABLE tech2d.assistant_teacher_schedule (id_professor integer, dia_semana integer, hora_inicio time, hora_fim time, disciplina text, turma text, andar text, sala text)',
  'CREATE TABLE tech2d.catalogo_atividades_professores (id_atividade text, titulo text, tipo text, professor text, disciplina text, disciplina_original text, data date, hora text, turma_original text, id_turma bigint, turma text, id_professor bigint, id_disciplina bigint, referencia_recorrencia text)',
  'CREATE TABLE tech2d.assistant_recurring_activities (id text, data jsonb)',
  'CREATE TABLE tech2d.apelidos_disciplinas (id_disciplina bigint, apelido text)',
  "INSERT INTO tech2d.professores VALUES (1,'Otávio Professor Fictício'),(2,'Caio Professor Fictício'),(3,'Helena Exemplo'),(4,'Helena Fictícia')",
  "INSERT INTO tech2d.apelidos_professores VALUES (1,'Otávio'),(2,'Prado')",
  "INSERT INTO tech2d.assistant_teacher_schedule SELECT 1, d, '00:00', '24:00', 'Matemática', '2° TECH D', '1', '12' FROM generate_series(0,6) d",
  "INSERT INTO tech2d.catalogo_atividades_professores (id_atividade,titulo,tipo,data,hora,turma,id_turma,disciplina) VALUES " +
    "('old','BI anterior','prova',(now() AT TIME ZONE 'America/Sao_Paulo')::date-2,'14:00','2° TECH D',1,'BI')," +
    "('other','Outra turma','prova',(now() AT TIME ZONE 'America/Sao_Paulo')::date-1,'14:00','2° TECH E',2,'Matemática')," +
    "('next','Quiz de inglês','prova',(now() AT TIME ZONE 'America/Sao_Paulo')::date+1,'11:40','2° TECH D',1,'Língua Inglesa')," +
    "('later','Prova de BI','prova',(now() AT TIME ZONE 'America/Sao_Paulo')::date+2,'14:00','2° TECH D',1,'BI')",
].join(';\n'))
await db.exec('CREATE ROLE tech2d_prod_ai_quota')
await db.exec(await readFile(new URL('./fixtures/quota.sql', import.meta.url), 'utf8'))

const previousFetch = globalThis.fetch
globalThis.fetch = async (url) => {
  assert.match(String(url), /^https:\/\/api\.groq\.com\//)
  assert.ok(providerResponses.length, 'Groq invocado sem intenção simulada')
  const next = providerResponses.shift()
  calls.push('groq')
  return typeof next === 'number' ? new Response(null, {status: next})
    : Response.json({choices: [{message: {content: JSON.stringify(next)}}]})
}
const env = {
  ASSISTANT_ENV:'production',
  PROD_DATABASE_URL:'postgresql://tech2d_prod_ai_reader@example.neon.tech/neondb',
  PROD_QUOTA_DATABASE_URL:'postgresql://tech2d_prod_ai_quota@example.neon.tech/neondb',
  GROQ_API_KEYS:'fixture-key-a,fixture-key-b,fixture-key-c',
  UNLIMITED_LIMIT_UIDS:'audit,integration', DAILY_MESSAGE_LIMIT:'20',
  KANBAN_ORIGIN:'https://example.invalid', CHAT_ORIGINS:'https://example.invalid',
  AGENDA_KANBAN: { async fetch(request) {
    const url = new URL(request.url)
    if (url.pathname === '/api/session/access') return new Response(null, {status: 204})
    const body = await request.json()
    calls.push(body.action)
    if (body.action === 'kanban-destinations') return Response.json({
      boards:[{id:'board',name:'Estudos',columns:[{id:'done',name:'Concluído',done:true},{id:'todo',name:'A fazer',done:false}]}],
    })
    const expose = card => ({task:{id:card.id,title:card.title},board:{id:'board',name:'Estudos'},column:{id:'todo',name:'A fazer'}})
    return Response.json(body.cards ? {results:body.cards.map(expose)} : expose(body.card))
  } },
}
const account = { uid:'audit',email:'audit@example.invalid' }
const send = (state, message, more = {}, settings = env, user = account, options) =>
  runChat(settings,state,{message,...more},user,'Bearer fixture',async () => {},options)
const fields = {title:'Estudar',description:'Revisar notas',due_date:null,priority:'none'}
const chosen = { ...fields,board_id:'board',column_id:'todo' }

const scenarios = [
  ['Admin', 'Limite configurado por administrador e contagem por conta com reenvio idempotente', async () => {
    const student = { uid: 'quota-configured-student' }
    const exempt = { uid: 'quota-configured-exempt' }
    const settings = { ...env, UNLIMITED_LIMIT_UIDS: exempt.uid }
    await db.query("INSERT INTO tech2d.config_assistente (id,limite_diario,versao,atualizado_por) VALUES (1,2,1,'fixture')")
    try {
      const first = await reserveQuota(settings, student, 'first')
      await db.query('UPDATE tech2d.config_assistente SET limite_diario=1 WHERE id=1')
      assert.deepEqual(await first.finalize(), { remaining_messages: 1 })
      await assert.rejects(reserveQuota(settings, student, 'next'), { code: 'daily_quota' })
      assert.deepEqual(await (await reserveQuota(settings, student, 'first')).finalize(), { remaining_messages: 1 })
      assert.deepEqual(await (await reserveQuota(settings, exempt, 'test')).finalize(), { unlimited_messages: true })
      await (await reserveQuota(settings, exempt, 'test')).finalize()
      const { rows } = await db.query(`SELECT firebase_uid, mensagens FROM tech2d.uso_contas_assistente
        WHERE firebase_uid IN ($1,$2) ORDER BY firebase_uid`, [student.uid, exempt.uid])
      assert.deepEqual(rows, [{ firebase_uid: exempt.uid, mensagens: 1 }, { firebase_uid: student.uid, mensagens: 1 }])
    } finally {
      await db.query('DELETE FROM tech2d.config_assistente WHERE id=1')
    }
  }],
  ['C01', 'Menu, opção 3, apelido, sala e continuação por pronome', async () => {
    const state = {}
    assert.match((await send(state,'oq vc faz')).answer,/3\. Cadê o Professor/)
    assert.match((await send(state,'3')).answer,/Qual professor/)
    assert.match((await send(state,'otávio')).answer,/sala 12/)
    assert.match((await send(state,'onde ele estará daqui 2 minutos?')).answer,/Otávio/)
  }],
  ['C02', 'Preposição, ambiguidade, lista de opções e correção de apelido', async () => {
    const before = globalThis.auditReaderConnections
    assert.match((await send({},'cadê no otávio')).answer,/sala 12/)
    assert.equal(globalThis.auditReaderConnections,before + 1)
    const state = {}
    assert.match((await send(state,'cadê a Helena')).answer,/1\. Helena Exemplo/)
    assert.match((await send(state,'2')).answer,/Helena Fictícia/)
    const typo = {}
    assert.match((await send(typo,'cadê o predo')).answer,/Você quis dizer Prado/)
    assert.match((await send(typo,'sim')).answer,/Caio Professor Fictício/)
  }],
  ['C02a', 'Ajuda sobre professores usa exemplos de conversa e oferece a grade completa', async () => {
    for (const message of ['Como vejo os horários dos professores?', 'Como posso consultar a grade de professores?']) {
      const { answer } = await send({}, message)
      assert.match(answer, /Onde a professora .* está agora\?/)
      assert.match(answer, /daqui a 30 minutos/)
      assert.match(answer, /https:\/\/tech-2d\.github\.io\/web\/professores\//)
      assert.doesNotMatch(answer, /\bteacher(?:_next)?\b/)
    }
  }],
  ['C03', 'Última prova retoma após 2d e exclui futuro e outras turmas', async () => {
    const state = {}
    assert.match((await send(state,'qual minha ultima prova')).answer,/qual turma/)
    assert.deepEqual((await send(state,'2d')).cards.map(c=>c.id),['old'])
  }],
  ['C04', 'Próxima prova com limite 1 e turma preferida', async () => {
    const before = globalThis.auditReaderConnections
    assert.deepEqual((await send({},'Qual a próxima prova?',{preferred_class:'2º Tec D'})).cards.map(c=>c.id),['next'])
    assert.equal(globalThis.auditReaderConnections,before + 1)
  }],
  ['C05', 'Card avulso, coluna sugerida, confirmação e repetição', async () => {
    providerResponses.push({action:'prepare_card',fields})
    const state = {}
    const before = calls.filter(x=>x==='kanban-create-card').length
    const {kanban} = await send(state,'Crie um card para estudar')
    assert.equal(kanban.column_id,'todo')
    assert.equal(calls.filter(x=>x==='kanban-create-card').length,before)
    const body = {action:'create',draft_id:kanban.id,fields:chosen}
    const create = () => runConfirmation(env,state,body,'Bearer fixture',async () => {})
    assert.deepEqual(await create(),await create())
    assert.equal(calls.filter(x=>x==='kanban-create-card').length,before+1)
  }],
  ['C06', 'Lote com dois cards vinculados e confirmação única', async () => {
    const state = {recent:[{id:'next'},{id:'later'}]}
    providerResponses.push({action:'prepare_card',fields,activity_ids:['next','later']})
    const {kanban} = await send(state,'Cria um para cada prova')
    assert.equal(kanban.state,'batch')
    assert.deepEqual(kanban.drafts.map(d=>d.activity_ids),[['next'],['later']])
    const result = await runConfirmation(env,state,{action:'create',draft_id:kanban.id,
      items:kanban.drafts.map(d=>({...chosen,...d.fields,draft_id:d.id}))},'Bearer fixture',async () => {})
    assert.equal(result.kanban.state,'batch_saved')
    assert.equal(result.kanban.cards.length,2)
  }],
  ['C07', 'Falta de espaço e bloqueio de atividade passada', async () => {
    const noSpace = {...env,AGENDA_KANBAN:{fetch:async()=>Response.json({missing:'space',boards:[]})}}
    providerResponses.push({action:'prepare_card',fields})
    assert.equal((await send({},'Crie um card',{},noSpace)).kanban.state,'missing')
    providerResponses.push({action:'prepare_card',fields})
    await assert.rejects(send({},'Cria card desta prova',{activity_id:'old'}),{status:422})
  }],
  ['C08', 'Vigésima mensagem, recusa da 21ª, virada do dia e exceção', async () => {
    const user = {uid:'limited',email:'limited@example.invalid'}
    for (let i=19;i>=0;i--) assert.equal((await send({},'oq vc faz',{},env,user)).remaining_messages,i)
    await assert.rejects(send({},'oq vc faz',{},env,user),{status:429,code:'daily_quota'})
    await db.query("UPDATE tech2d.limites_mensagens_ia SET data_uso=data_uso-1 WHERE firebase_uid='limited'")
    assert.equal((await send({},'oq vc faz',{},env,user)).remaining_messages,19)
    assert.equal((await send({},'oq vc faz')).unlimited_messages,true)
    assert.equal((await send({},'oq vc faz',{},env,{...account,uid:'same-email'})).unlimited_messages,undefined)
    const settings = {...env, DAILY_MESSAGE_LIMIT:'1'}
    const concurrent = {...user,uid:'concurrent'}
    const first = await reserveQuota(settings,concurrent,'first')
    await assert.rejects(reserveQuota(settings,concurrent,'second'),{status:429,code:'chat_busy'})
    await db.query("UPDATE tech2d.reservas_mensagens_ia SET expira_em=now()-interval '1 minute' WHERE firebase_uid='concurrent'")
    const replacement = await reserveQuota(settings,concurrent,'second')
    assert.equal((await replacement.finalize()).remaining_messages,0)
    assert.equal((await replacement.finalize()).remaining_messages,0)
    assert.equal((await reserveQuota(settings,concurrent,'second')).completed,true)
    await assert.rejects(first.finalize(),{code:'chat_busy'})
  }],
  ['C09', 'Fallback após 429 de chave e esgotamento das três chaves', async () => {
    providerResponses.push(429,{action:'reply',answer:'Oi!'})
    assert.equal((await send({},'Oi')).answer,'Oi!')
    providerResponses.push(429,503,429)
    await assert.rejects(send({},'Olá'),{status:503})
  }],
  ['C10', 'Entrada Worker sem login, origem recusada e bloqueio do portal', async () => {
    const request = (origin) => new Request('https://worker.invalid/api/chat',{method:'POST',headers:{Origin:origin}})
    assert.equal((await worker.fetch(request('https://example.invalid'),env)).status,401)
    assert.equal((await worker.fetch(request('https://other.invalid'),env)).status,403)
    await assert.rejects(requirePortalAccess({...env,AGENDA_KANBAN:{fetch:async()=>new Response(null,{status:403})}},'Bearer fixture'),{status:403})
    await db.exec("CREATE TABLE tech2d.bloqueios_portal_qa (firebase_uid text, expira_em timestamptz); INSERT INTO tech2d.bloqueios_portal_qa VALUES ('blocked', now()+interval '1 minute'), ('expired', now()-interval '1 minute')")
    const connect = async (_url, role) => {
      assert.equal(role,'tech2d_neon_qa_api')
      return {query:(...args)=>db.query(...args),end:async()=>{}}
    }
    await requireQaPortalAccess(env,{uid:'expired'},connect)
    await assert.rejects(requireQaPortalAccess(env,{uid:'blocked'},connect),{status:403,code:'agenda-access-blocked'})
  }],
  ['C11', 'Durable Object serializa, persiste, limpa e expira a prévia', async () => {
    const entries = new Map()
    const session = new AssistantSession({storage:{
      get:k=>entries.get(k),put:(k,v)=>entries.set(k,structuredClone(v)),delete:k=>entries.delete(k),setAlarm:()=>{},
    }},env)
    const run = (action,message) => session.fetch(new Request('https://session.internal/',{method:'POST',body:JSON.stringify({action,account,id:'auditoria',body:{message}})}))
    const [menu,selection] = await Promise.all([run('chat','oq vc faz'),run('chat','3')])
    assert.match((await menu.json()).answer,/3\. Cadê/)
    assert.match((await selection.json()).answer,/Qual professor/)
    entries.get('chat').expires = Date.now()-1
    assert.equal((await run('kanban','')).status,404)
    assert.equal((await run('close','')).status,204)
    assert.equal(entries.has('chat'),false)
  }],
  ['C11a', 'Reenvio administrativo revalida a permissão e não persiste o resultado pessoal', async () => {
    const entries = new Map()
    let allowed = true
    let calls = 0
    const session = new AssistantSession({storage:{
      get:k=>entries.get(k),put:(k,v)=>entries.set(k,structuredClone(v)),delete:k=>entries.delete(k),setAlarm:()=>{},
    }}, {...env, AGENDA_KANBAN: { async fetch(request) {
      calls++
      assert.equal(request.headers.get('Authorization'), 'Bearer original')
      const { from, to } = Object.fromEntries(new URL(request.url).searchParams)
      return allowed ? Response.json({ from, to, coveredFrom: to, matched: 1, accounts: [{label:'Pessoa Privada',accesses:3}] })
        : new Response(null, { status: 403 })
    } } })
    const run = () => session.fetch(new Request('https://session.internal/', { method:'POST', body:JSON.stringify({
      action:'chat', account:{...account,uid:'admin-replay'}, id:'audit-admin', authorization:'Bearer original',
      body:{message:'Quem mais usa o Kanban?', request_id:'audit-admin-analytics'},
    }) }))
    const first = await (await run()).json()
    assert.match(first.answer,/Pessoa Privada/)
    assert.doesNotMatch(JSON.stringify(entries.get('chat')),/Pessoa Privada/)
    allowed = false
    const second = await (await run()).json()
    assert.match(second.answer,/apenas para superadministradores/)
    assert.equal(second.remaining_messages,first.remaining_messages)
    assert.equal(calls,2)
  }],
  ['C12', 'Resposta ao professor não grava o card e comando explícito confirma os campos revisados', async () => {
    const state = {draft:{state:'draft',id:'pending',boards:[{id:'board',columns:[{id:'todo'}]}],
      board_id:'board',column_id:'todo',fields,activity_ids:[]}}
    assert.match((await send(state,'cadê o predo')).answer,/Você quis dizer Prado/)
    const before = calls.filter(action => action === 'kanban-create-card').length
    assert.match((await send(state,'sim',{draft:{draft_id:'pending',fields:chosen}})).answer,/Caio Professor Fictício/)
    assert.equal(calls.filter(action => action === 'kanban-create-card').length,before)
    const draft = {draft_id:'pending',fields:{...chosen,title:'Título revisado'}}
    const saved = await send(state,'cria o card',{draft})
    assert.equal(saved.kanban.task.title,'Título revisado')
    assert.equal((await send(state,'cria o card',{draft})).kanban.task.id,saved.kanban.task.id)
    assert.equal(calls.filter(action => action === 'kanban-create-card').length,before+1)
  }],
  ['C13', 'Consome a escolha da atividade sem Groq e mantém a proposta de card', async () => {
    const state = {}
    providerResponses.push({action:'prepare_card',fields,link_required:true,types:['prova']})
    assert.match((await send(state,'Crie um card para uma prova',{preferred_class:'2d'})).answer,/1\. Quiz de inglês/)
    assert.match((await send(state,'9')).answer,/Responda com o número/)
    const {kanban} = await send(state,'2')
    assert.deepEqual(kanban.activity_ids,['later'])
    assert.deepEqual(kanban.fields,fields)
  }],
  ['C14', 'Falha do modelo libera a vaga e uma resposta retomada só cobra uma vez', async () => {
    providerResponses.push(429,429,429)
    await assert.rejects(send({},'Quais trabalhos de matemática?',{},env,{uid:'failure',email:'failure@example.invalid'}),{status:503})
    const user = {uid:'failure',email:'failure@example.invalid'}
    const query = () => db.query("SELECT quantidade FROM tech2d.limites_mensagens_ia WHERE firebase_uid='failure'")
    assert.equal((await query()).rows.length,0)
    const state = {}
    let receipt
    const operation = 'retry-chat'
    const record = async result => { receipt = result }
    const result = await send(state,'oq vc faz',{},env,user,{operation,record})
    assert.equal(result.remaining_messages,19)
    assert.deepEqual(await send(state,'oq vc faz',{},env,user,{operation,receipt}),result)
    assert.equal((await query()).rows[0].quantidade,1)
    assert.equal(state.history.length,1)
  }],
  ['C15', 'Valida saída do provedor e corpo HTTP sem chamar operações inválidas', async () => {
    const before = calls.filter(x=>x.startsWith('kanban')).length
    providerResponses.push(null,{action:'unknown'},{action:'reply',answer:'Oi!'})
    assert.equal((await send({},'Olá')).answer,'Oi!')
    providerResponses.push({action:'prepare_card',fields:{title:13}},{action:'agenda',types:['invalid']},null)
    await assert.rejects(send({},'Ajuda aí'),{status:503,code:'interpretation_unavailable'})
    assert.equal(calls.filter(x=>x.startsWith('kanban')).length,before)
    assert.equal(validChatBody({message:'sim',request_id:'abc',draft:{draft_id:'pending',fields:chosen}}),true)
    assert.equal(validChatBody({message:'sim',request_id:{},draft:{draft_id:'pending',fields:chosen}}),false)
  }],
  ['C16', 'API real grava no banco migrado e repete sem duplicar', async () => {
    const { migrateDatabase } = await import(apiModule('test/fixtures/migrate-database.js'))
    const { commitDocuments, readDocument, context } = await import(apiModule('src/document-store.js'))
    const { createHandler } = await import(apiModule('src/worker.js'))
    const storage = new PGlite()
    try {
      await migrateDatabase(storage)
      const user = {uid:'integration',email:'audit@example.invalid'}
      const path = 'personalKanban/' + user.uid
      const stamp = {__tech2dType:'serverTimestamp'}
      const identity = {user}
      const workspace = {ownerId:user.uid,schemaVersion:1,createdAt:stamp,updatedAt:stamp,
        boards:[{id:'board',name:'Estudos',color:'purple',compact:false,
          columns:[{id:'todo',name:'A fazer',color:'blue',done:false}],tasks:[]}]}
      await commitDocuments(storage,identity,{id:crypto.randomUUID(),writes:[{op:'set',path,data:workspace}]})
      const handler = createHandler({verify:async()=>user,connect:async()=>({query:(...args)=>storage.query(...args),end:async()=>{}})})
      const settings = {...env,KANBAN_ORIGIN:'https://tech-2d.github.io',AGENDA_KANBAN:{
        fetch:(input)=>handler(input instanceof Request ? input : new Request(input),{ASSISTANT_KANBAN_ONLY:'true'}),
      }}
      const state = {}
      providerResponses.push({action:'prepare_card',fields})
      const {kanban} = await send(state,'Cria um card',{},settings,user)
      assert.equal(kanban.state,'draft')
      const body = {action:'create',draft_id:kanban.id,fields:chosen}
      const confirm = () => runConfirmation(settings,state,body,'Bearer fixture',async()=>{})
      const saved = await confirm()
      assert.equal(saved.kanban.state,'saved')
      // Descarta a resposta em cache para verificar a idempotência também na API.
      delete state.draft.saved
      const retry = await confirm()
      assert.equal(retry.kanban.state,'saved')
      assert.equal(retry.kanban.task.id,saved.kanban.task.id)
      const document = await readDocument(storage,await context(storage,identity),path)
      assert.deepEqual(document.data.boards[0].tasks.map(task=>task.id),[kanban.id])
      const read = target => handler(new Request('https://qa.invalid/api/data',{method:'POST',
        headers:{'Content-Type':'application/json',Origin:'https://tech-2d.github.io'},
        body:JSON.stringify({action:'get',path:target}),
      }),{ASSISTANT_KANBAN_ONLY:'true'})
      assert.equal((await read(path)).status,200)
      assert.equal((await read('personalKanban/another-user')).status,404)
      const personal = await send(state, 'Meu Kanban', {}, settings, user)
      assert.deepEqual(personal.kanban_result.cards, [
        { title: fields.title, board: 'Estudos', due_date: null, situation: 'open' },
      ])
    } finally {
      await storage.close()
    }
  }],
  ['C17', 'Próxima e última prova respeitam horário, instante de início e prova sem horário', async () => {
    await db.query(`INSERT INTO tech2d.catalogo_atividades_professores
      (id_atividade,titulo,tipo,data,hora,turma,id_turma)
      VALUES ('today','Prova de hoje','prova',(now() AT TIME ZONE 'America/Sao_Paulo')::date,'09:00','2° TECH D',1),
             ('unknown','Prova sem hora','prova',(now() AT TIME ZONE 'America/Sao_Paulo')::date,NULL,'2° TECH D',1)`)
    const {rows:[{day}]} = await db.query("SELECT ((now() AT TIME ZONE 'America/Sao_Paulo')::date)::text AS day")
    const search = (at, message = 'Qual a próxima prova?') =>
      send({},message,{preferred_class:'2d'},env,account,{now:new Date(day + 'T' + at + '-03:00')})
    assert.deepEqual((await search('08:59:00')).cards.map(c=>c.id),['today','unknown'])
    for (const time of ['09:00:00','09:01:00']) {
      const result = await search(time)
      assert.deepEqual(result.cards.map(c=>c.id),['next','unknown'])
      assert.match(result.answer,/sem horário/)
      assert.deepEqual((await search(time,'Qual minha última prova?')).cards.map(c=>c.id),['today'])
    }
  }],
  ['C18', 'Mede e distingue falhas por etapa sem registrar mensagem, conta ou token', async () => {
    const seen = []
    const log = console.log
    console.log = (event, data) => { if (event === 'assistant_stage') seen.push(data) }
    try {
      providerResponses.push(429,503,429)
      await assert.rejects(send({},'Mensagem privada do teste',{},env,account,{traceId:'fixture-groq'}),{status:503})
      const brokenData = {...env,PROD_DATABASE_URL:'postgresql://invalid.example.invalid/neondb'}
      await assert.rejects(send({},'Qual a próxima prova?',{preferred_class:'2d'},brokenData,account,{traceId:'fixture-agenda'}))
      providerResponses.push({action:'prepare_card',fields})
      const brokenKanban = {...env,AGENDA_KANBAN:{fetch:async()=>Response.json({}, {status:503})}}
      await assert.rejects(send({},'Crie um card',{},brokenKanban,account,{traceId:'fixture-kanban'}),{status:503})
      const anonymous = new Request('https://worker.invalid/api/classes')
      assert.equal((await worker.fetch(anonymous,env)).status,401)
    } finally {
      console.log = log
    }
    assert.deepEqual(seen.filter(x=>x.stage==='groq'&&x.traceId==='fixture-groq').map(x=>x.outcome),['http_429','http_503','http_429'])
    for (const stage of ['firebase','agenda','kanban_prepare']) {
      assert.ok(seen.some(x=>x.stage===stage&&x.outcome==='failed'&&Number.isFinite(x.elapsedMs)))
    }
    assert.doesNotMatch(JSON.stringify(seen),/Mensagem privada|fixture-token|example\.invalid/)
  }],
  ['C19', 'Esclarece a fonte, consulta ambas e respeita a quantidade pedida no seguimento', async () => {
    const state = {}
    const settings = { ...env, AGENDA_KANBAN: { async fetch(request) {
      assert.equal(request.headers.get('Authorization'), 'Bearer fixture')
      const input = await request.json()
      assert.deepEqual(input, { action: 'get', path: 'personalKanban/audit' })
      const columns = [{ id: 'todo', done: false }, { id: 'done', done: true }]
      const tasks = [
        { title: 'Sem prazo', columnId: 'todo' },
        { title: 'Com prazo', columnId: 'todo', dueDate: '2020-02-29' },
        { title: 'Finalizado', columnId: 'done', dueDate: '2019-01-01' },
      ]
      return Response.json({ document: { path: input.path, data: { boards: [{ name: 'Estudos', columns, tasks }] } } })
    } } }
    const ask = message => send(state, message, { preferred_class: '2d' }, settings)
    const question = 'Você quer as atividades da sua turma, seus cartões do Kanban ou ambos?'
    assert.equal((await ask('qq eu tenho p faze')).answer, question)
    assert.equal((await ask('s')).answer, question)
    const both = await ask('ambos')
    assert.match(both.answer, /\*\*Agenda\*\*[\s\S]*\*\*Meu Kanban\*\*/)
    assert.ok(both.cards.length)
    assert.deepEqual(both.kanban_result.cards.map(card => card.title), ['Com prazo', 'Sem prazo'])
    await ask('Qual minha próxima tarefa?')
    const one = await ask('e no kanbam?')
    assert.deepEqual(one.kanban_result.cards, [{ board: 'Estudos', title: 'Com prazo', due_date: '2020-02-29', situation: 'open' }])
    assert.equal(one.kanban_result.has_more, false)
    assert.doesNotMatch(JSON.stringify(state.history), /Com prazo|Finalizado|Estudos/)
  }],
  ['C20', 'Combina Agenda e professor e mantém os resultados das fontes disponíveis', async () => {
    const both = await send({}, 'Quais provas tenho e onde tá o Otávio?', { preferred_class: '2d' })
    assert.match(both.answer, /\*\*Agenda\*\*[\s\S]*sala 12/)
    assert.ok(both.cards.length)
    const settings = { ...env, AGENDA_KANBAN: { fetch: async () => new Response(null, { status: 503 }) } }
    providerResponses.push({ action: 'parallel_read', requests: [
      { action: 'agenda', types: ['prova'] }, { action: 'kanban_read' },
    ] })
    const partial = await send({}, 'Mostra minhas provas e meus cartões pendentes', { preferred_class: '2d' }, settings)
    assert.match(partial.answer, /Não consegui consultar o Meu Kanban/)
    assert.ok(partial.cards.length)
  }],
  ['C21', 'Preserva as consultas de Notas publicadas e retoma o Meu Kanban', async () => {
    const state = {}
    const settings = { ...env, AGENDA_KANBAN: { async fetch(request) {
      assert.equal(request.headers.get('Authorization'), 'Bearer fixture')
      if (new URL(request.url).pathname === '/api/data') {
        assert.deepEqual(await request.json(), { action: 'get', path: 'personalKanban/audit' })
        return Response.json({ document: null })
      }
      assert.equal(new URL(request.url).pathname, '/api/pegaki')
      assert.equal(request.method, 'GET')
      return Response.json({ notebook: {
        formulaVersion: 'tech-2026-v1',
        modes: { s1: 'media', s2: 'media' },
        grades: { 'Língua Inglesa': { s1avg: '5', s2avg: '6' } },
      } })
    } } }
    const ask = message => send(state, message, { preferred_class: '2d' }, settings)
    for (const [message, operation, answer] of [
      ['Como estou em Inglês?', 'grades_lookup', /média anual: 5,83/],
      ['Quanto preciso tirar na recuperação em Inglês?', 'grades_target', /recuperação final/],
      ['Simule Inglês com 8 na recuperação', 'grades_simulate', /Simulação com recuperação final 8,00/],
      ['Quais matérias devo priorizar?', 'grades_attention', /Língua Inglesa/],
      ['Quais provas tenho nas matérias em risco?', 'grades_exams', /provas/i],
      ['Passei de ano?', 'grades_year_outcome', /Recuperação final pendente/],
      ['Qual foi minha maior nota?', 'grades_highest', /6,00/],
      ['Qual foi minha menor nota?', 'grades_lowest', /5,00/],
    ]) {
      const result = await ask(message)
      assert.equal(result.notes_operation, operation)
      assert.equal(result.private_notes, true)
      assert.match(result.answer, answer)
    }
    assert.ok(!state.history?.length)
    assert.equal((await ask('o que tenho para fazer?')).answer, 'Você quer as atividades da sua turma, seus cartões do Kanban ou ambos?')
    assert.deepEqual((await ask('e no kanbam?')).kanban_result.cards, [])
  }],
]

try {
  for (const [id, description, run] of scenarios) {
    if (id === 'C16' && !apiCheckout) {
      console.log(id + ' • ignorado sem D2_AGENDA_API_CHECKOUT')
      continue
    }
    await run()
    assert.equal(providerResponses.length,0)
    console.log(id + ' • ' + description)
  }
} finally {
  globalThis.fetch = previousFetch
  await db.close()
}
