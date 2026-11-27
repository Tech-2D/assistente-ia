# Tarefas

- [x] Integrar operações com Notas e Agenda, incluindo maior e menor nota.
- [x] Verificar cálculos, isolamento, ambiguidades e rastreamento. Os 17 testes focados e a auditoria do Assistente passaram.
- [x] Publicar no Worker de produção. A versão `3f09d55b-49b7-4d1a-9ea5-ebd94543e000` inclui maior e menor nota e retornou HTTP 200 em `/ready`. As respostas com caderno preenchido foram verificadas com dados sintéticos nos testes locais.
- [x] Adicionar a consulta de aprovação anual e organizar as opções de disciplina em Markdown. Os 19 testes focados e a auditoria do Assistente passaram.
- [x] Publicar ambas as mudanças. A versão `dd1196ce-1bf2-4718-b53a-52561a8f723c` atende 100% do tráfego e retornou HTTP 200 em `/ready`. A validação das respostas usou cadernos sintéticos.
- [x] Validar e publicar o resumo anual compacto. Os 19 testes focados e a auditoria passaram. A versão `627fc3fa-68d6-4d14-8dd5-0fcc9606d8b5` foi publicada e retornou HTTP 200 em `/ready`.

- [x] Conferir a integração com a revisão f084f92. Os 20 testes focados e a auditoria do Assistente passaram com o código atual da main.
- [x] Consolidar os módulos fonte no checkout da main. Os 20 testes focados, a auditoria e o empacotamento do Worker oficial em modo de simulação passaram.
