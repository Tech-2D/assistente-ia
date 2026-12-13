# Assistente D2 da Tech-2D

O D2 da Agenda é um Cloudflare Worker em JavaScript. O portal usa o endpoint existente do Worker. A API da Agenda continua responsável pelos dados, permissões e operações de gravação. O código Python na raiz é o [protótipo original](docs/legacy-python-readme.md).

## Worker

- `worker/src/assistant-worker.js` verifica o acesso e encaminha a conversa ao Durable Object.
- `worker/src/assistant-runtime.js` escolhe a operação. `assistant-groq.js` e `assistant-policy.js` interpretam pedidos que precisam do modelo.
- Os módulos de Agenda, Professores, Kanban e Notas executam as consultas. As notas pessoais são processadas no Worker e ficam fora do texto dos traces e do contexto enviado ao modelo.
- `assistant-quota.js` aplica a cota e `assistant-tracing.js` envia os traces em segundo plano.

## Testar e publicar

Use Node.js 24. Rode os comandos em `worker/`.

```sh
npm ci
npm test
npm run test:assistant
npm run check:prod
npm run check:qa
```

O cenário de integração com a API real usa um banco local e um checkout de `Tech-2D/api` com dependências instaladas. Para incluí-lo na auditoria, informe o caminho desse checkout em `D2_AGENDA_API_CHECKOUT`.

Para publicar, use o perfil Wrangler da equipe e execute `npm run deploy -- --profile tech-2d`. Para QA use `npm run deploy:qa -- --profile tech-2d`. Os dois comandos preservam as variáveis provisionadas no Worker. As credenciais, destino e opções do LangSmith são configurados na Cloudflare. Confirme `/ready` após a publicação e use o histórico de versões da Cloudflare se precisar restaurar o deploy anterior.

Os diagnósticos autenticados ficam em `worker/scripts/verify-assistant-qa-*.js`. A API de QA da Agenda e o esquema compartilhado são administrados em `Tech-2D/api`.
O teste de navegação em QA usa uma conta controlada. Informe `QA_TEACHER_NAME` para a busca pela grade e `QA_TEACHER_TYPO` e `QA_TEACHER_ALIAS` para testar a correção de apelidos. Os modos `--access` e `--unlimited` só precisam dos dados da conta e do banco de QA.

Superadministradores podem consultar acessos pelo chat, por exemplo “Quem mais usa o Kanban nos últimos 30 dias?” ou “Quais usuários entraram hoje?”. A API da Agenda valida a permissão em cada consulta. O D2 usa os acessos registrados pelo painel, com histórico de até 90 dias. Resultados nominativos ficam fora do modelo, dos traces e do histórico persistido no Worker.

No LangSmith, filtre pelo nome `D2 / avaliação` e pela métrica `d2_satisfacao` (1 para gostei, 0 para não gostei). O registro inclui os textos tratados pelo filtro de privacidade quando alguém vota. Consultas de Notas e análises administrativas registram só a operação e a nota de satisfação. Use o projeto privado já configurado para o Worker.
