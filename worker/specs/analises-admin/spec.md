# Análises administrativas do D2

Superadministradores podem consultar quem mais acessou o portal ou uma área, listar contas que acessaram em um período e contar usuários ativos. O recorte pode ser dia, mês ou últimos dias. Sem período, o ranking usa os últimos 30 dias. Os acessos são registros autenticados por área e intervalo de meia hora. As respostas informam o recorte realmente disponível no histórico.

A API revalida a permissão em cada consulta, inclusive nos reenvios. Resultados nominativos ficam fora do modelo, dos traces com conteúdo e do histórico persistido. Contas sem a permissão das estatísticas recebem uma recusa.
