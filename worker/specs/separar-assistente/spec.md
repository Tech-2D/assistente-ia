# Separar o D2 da API da Agenda

O repositório do D2 deve conter o Worker, o agente, prompts, ferramentas, rastreamento e configuração de deploy. A API mantém autenticação, permissões e armazenamento dos dados que o D2 usa. O endereço do chat, as sessões e os contratos com a Agenda devem continuar funcionando.

Aceite

- O Worker pode ser testado e publicado a partir de um checkout de `Tech-2D/assistente-ia`.
- O checkout público contém configuração de build e exemplos sintéticos. Os segredos e o destino dos traces são provisionados na Cloudflare.
- A API retém seus pontos de integração protegidos. O caminho que confirma cards conserva a regra de idempotência.
- A produção usa o mesmo Worker e mantém o vínculo com a API da Agenda.
