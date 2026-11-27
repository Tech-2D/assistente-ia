# Notas no D2

O D2 consulta o caderno autenticado de Notas para mostrar notas, calcular a nota necessária, simular cenários, resumir prioridades e cruzá-las com provas da Agenda.

- Usar o ano letivo informado ou o ano atual em Brasília. Esclarecer disciplinas, campos e semestres ambíguos.
- Aplicar o cálculo existente de Notas com valores ausentes, pesos e recuperação. Simulações são somente leitura.
- Cruzar disciplinas com a Agenda da turma escolhida, sem presumir que uma prova é N1 ou N2.
- Preservar a separação por conta. Manter conteúdo dos turnos de Notas fora da Groq e dos traces do LangSmith.
- Para maior ou menor nota, comparar os valores lançados nos modos ativos de cada semestre e na recuperação final. Exibir ano, valor e empates, incluindo notas zero.
- Perguntas sobre aprovação no ano recebem um resumo das disciplinas do caderno, com aprovação direta, aprovação após recuperação, recuperação final, média insuficiente e notas pendentes. O caderno não é fonte de confirmação oficial do ano.
- Ao pedir a disciplina, apresentar uma lista Markdown em ordem alfabética. Se houver um nome ambíguo, listar somente os resultados correspondentes.
- O resumo anual informa o total de aprovações diretas. As demais situações mostram até quatro disciplinas por grupo e apontam para Notas quando houver mais.
