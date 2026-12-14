# Plano

Emitir um comprovante cifrado, vinculado à conta e à resposta, no Worker. Validar a sessão e o comprovante e salvar a avaliação no LangSmith. No portal, mostrar os botões abaixo da resposta após a digitação e permitir reenviar o voto quando houver erro. Publicar primeiro o Worker, depois o portal.

Quando a avaliação é enviada, encaminhar a resposta e o voto juntos na ingestão multipart do LangSmith. Preservar o identificador do voto em reenvios e registrar apenas o status técnico de falhas do provedor.
