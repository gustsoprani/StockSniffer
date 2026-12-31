# Comportamento do robô

O que o StockSniffer faz em cada situação, com os prazos e os limites. Os valores que dá para ajustar ficam em [`src/config.ts`](../src/config.ts).

## Cadastro de uma peça

O `/add <link>`, ou só o link colado no chat, lê a página e mostra uma prévia com a foto, os preços e os tamanhos. Os botões marcam os tamanhos a vigiar, e também dá para escrever ("M e G"). Peça vendida num tamanho só, como um boné, pula essa pergunta. Depois o robô pede o preço-alvo, que é opcional.

Um link pode vigiar vários tamanhos, e o robô mostra cada um com o próprio estoque. Ele reconhece uma loja nova pela página e a grava com o módulo da plataforma dela. Se a loja estiver bloqueando o robô, a resposta vem com o botão "Tentar de novo", que faz uma visita por toque.

O `/tamanhos` troca os tamanhos vigiados e mantém o histórico e o preço-alvo. Colar o link de uma peça já cadastrada oferece essa troca, mesmo que o link seja outro (com variante, dentro de uma coleção, com ou sem `www`) ou que a loja tenha renomeado a peça.

## De quanto em quanto tempo ele visita

O agendador roda a cada minuto e faz até três visitas, uma por loja. A exceção é a loja que acabou de reabrir, que pode ter mais de um link checado no mesmo minuto.

O próximo horário de um link depende do que a última checagem encontrou:

| Última checagem                                                                     | Próxima                                                      |
| ----------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| tamanho vigiado disponível ou esgotado                                              | 30 min                                                       |
| tamanho vigiado com até 3 unidades                                                  | 10 min                                                       |
| falha para abrir ou ler a página, ou nenhum tamanho em comum com a leitura anterior | 15 min, dobrando a cada vez seguida, até 6 h                 |
| erro do próprio robô                                                                | 5 min na primeira vez, depois como as outras falhas          |
| produto fora do ar (404 ou 410)                                                     | 15 min, dobrando, até 2 h                                    |
| link que redireciona, com suspeita de loja fechada                                  | 15 min                                                       |
| salto grande ou ids novos                                                           | 2 a 3 min, para a segunda leitura                            |
| alerta que o Telegram recusou                                                       | 2, 4, 8, 16 e 32 min, sem passar do intervalo normal do link |

Os intervalos variam até 15%, para mais ou para menos, e assim as checagens não andam em bloco. O estoque em unidades só existe nas plataformas que mostram a quantidade (Uoou e Nuvemshop).

## Loja que bloqueia o robô

Contam como bloqueio uma página anti-robô e um 401, 403 ou 429 sem redirecionamento. O bloqueio é da loja, então ela inteira entra em espera, e o agendador não visita nenhum link dela até a espera acabar. A espera começa em 30 minutos (uma hora na Shopify) e dobra a cada bloqueio seguido, até 2 horas. Quando a resposta traz `Retry-After`, o robô espera pelo menos o que a loja pede, até 6 horas.

O `/checar` e o botão Checar visitam a loja mesmo assim, e qualquer resposta que não seja bloqueio tira a loja da espera.

Um bloqueio não gera aviso na hora, porque vai e volta ao longo do dia. Se a loja que bloqueia passa 12 horas sem nenhuma leitura, sai uma mensagem sem som.

## Loja que fecha

Um link que passa a redirecionar para uma página que não é de produto levanta a suspeita de que a loja fechou, e o robô visita a página inicial. A loja conta como fechada se essa página redireciona para um endereço novo, não existe mais ou perdeu a maior parte dos links internos. Antes de dar a loja como fechada, o robô lê também outra peça dela, se houver uma cadastrada. Se a peça abre, a loja está aberta, e o link que redireciona entra na conta de link com problema. Um erro do servidor na página inicial não decide nada, e a visita se repete em 15 minutos.

Na Shopify, a página de senha (`/password`) já basta para dar a loja como fechada.

Com a loja fechada, o robô para de checar as peças e visita a página inicial a cada 15 minutos. Quando ela não mostra a loja aberta, ele lê também uma peça sorteada e, se a peça abre, a loja reabre. Se a página inicial bloqueia o robô e a peça não abre, a loja entra em espera, como em qualquer bloqueio. Com a loja aberta, um bloqueio na página inicial só adia a próxima visita a ela, e os links seguem no horário.

## Alertas

| Alerta                       | Quando sai                                                      |
| ---------------------------- | --------------------------------------------------------------- |
| reposição                    | um tamanho vigiado volta ao estoque                             |
| estoque baixo                | restam até 2 unidades; com vários tamanhos, vale o que tem mais |
| preço-alvo                   | o preço chega no alvo                                           |
| queda de preço               | o preço cai 3% ou mais em relação ao do último aviso            |
| tamanho sumido               | um tamanho vigiado fica 2 dias fora da página                   |
| link com problema            | três falhas seguidas, da página, da rede ou do próprio robô     |
| loja fechada e loja reaberta | a loja fecha ou reabre                                          |
| loja bloqueando              | 12 horas sem nenhuma leitura; sai sem som                       |

O preço comparado é o do Pix, quando a loja mostra um, ou o do cartão. Com todos os tamanhos vigiados esgotados não sai alerta de preço, e a mensagem de reposição já traz os preços.

Preço-alvo e estoque baixo só avisam de novo depois que a condição deixa de valer.

A queda conta a partir do preço do último aviso ou, se ainda não houve nenhum, do cadastro, e assim as quedas pequenas somam. Um preço que fica uma semana acima dessa referência vira a referência nova, para uma promoção antiga não calar as próximas. O preço "De" aparece junto de uma queda, e sozinho não gera alerta.

Quando um tamanho some da página, quase sempre é a loja que trocou o nome dele. O aviso traz os tamanhos que a página mostra agora: o toque num deles faz a troca, e "Manter" deixa como está.

## Leitura que não bate com a anterior

Às vezes a página abre e o que ela mostra não combina com a leitura anterior. Nesses casos, a leitura só vale quando se repete. Enquanto espera, o robô não avisa, não grava a mudança e não conta falha.

- Nenhum tamanho em comum com a leitura anterior: vale na terceira checagem seguida.
- Os mesmos tamanhos com outros ids: há loja que cria a peça de novo na reposição. A segunda leitura vem 2 a 3 minutos depois e basta se mostrar os mesmos ids.
- Salto grande (o preço cai pela metade ou dobra, ou a peça inteira esgota com um tamanho vigiado à venda): a segunda leitura também vem 2 a 3 minutos depois. Se ela mostra outro salto, o robô espera duas leituras seguidas iguais, por até uma hora, e depois fica com a do momento.

Nos dois primeiros casos, o robô avisa que a leitura nova virou a base e não compara o preço com o de antes. Se falta nela um tamanho vigiado, o aviso traz os botões para escolher outro. Um erro de rede ou um bloqueio entre as duas leituras não descarta a primeira.

## Preço em outra moeda

Algumas lojas da Shopify mostram o preço na moeda de quem visita, e o robô visita dos Estados Unidos. Ele confere a moeda da página no `/add` e antes de aceitar um salto grande de preço, e preço que não está em real conta como falha. Se a página não abre ou não diz a moeda, o salto espera até uma hora por uma que diga. Depois disso ele vale, e o alerta diz que a moeda não foi conferida. A prévia do `/add` dá o mesmo aviso.

## Página tirada do cache

A loja pode responder com uma cópia guardada da página. Quando a cópia tem mais de uma hora (o cabeçalho `Age` diz), o cartão e os alertas mostram de que horas ela é.

## Alerta que o Telegram não aceita

A mensagem sai antes de qualquer gravação. Se o Telegram recusa, a checagem mantém o estado antigo, e a próxima vê a mesma mudança e tenta de novo, nos prazos da tabela de intervalos. Quando o Telegram limita o envio e pede uma espera, o robô espera pelo menos isso. Depois da quinta tentativa, o link volta ao intervalo normal, e a conferência das 9h conta o caso.

Se o motivo acaba antes de o alerta sair (o tamanho voltou e esgotou de novo), o robô guarda o que era e quando foi, e a conferência das 9h também conta.

## Conferência das 9h

Todo dia às 9h, no horário de Brasília, o robô confere se está tudo em dia e só manda mensagem se achar um destes problemas:

- link que o agendador parou de checar, ou loja fechada que ele parou de visitar
- alerta que não saiu depois de cinco tentativas, que ficou preso (loja fechada, loja bloqueando ou página com falha) ou que perdeu o motivo antes de sair
- loja sem nenhuma leitura há mais de 12 horas
- três falhas seguidas no mesmo link ou na mesma loja, a última por erro do próprio robô
- página que continua falhando um dia depois do alerta dela
- link que redireciona enquanto a página inicial da loja não responde, porque aí o robô não sabe se ela fechou
- webhook do Telegram sem configuração, com erro de entrega nas últimas 24 horas ou sem resposta à consulta

Na segunda-feira a mensagem sempre sai: é o resumo da semana, com as mudanças de preço e estoque, a última checagem de cada loja e os problemas, se houver. Sem problema nenhum, ele chega sem som. O primeiro resumo do mês lembra do backup do banco.

Se a conferência para num erro ou o Telegram não aceita a mensagem, o robô tenta de novo de hora em hora. O resumo que não saiu na segunda ainda sai como resumo na terça.

## Vigia externo

A cada 10 minutos o robô chama o [healthchecks.io](https://healthchecks.io), que manda e-mail quando as chamadas param. Com a tolerância de uma hora, o e-mail sai uns 70 minutos depois da última chamada.

A chamada vai como falha quando duas conferências seguidas acham algum destes problemas:

- link ou loja fechada que ninguém visita
- alerta que não saiu depois de cinco tentativas
- três falhas seguidas, a última por erro do robô
- conferência das 9h que falhou mais de uma vez
- Telegram recusando a última mensagem do robô

A chamada leva só contagens, nunca o nome de uma loja ou de uma peça.

## Painel e comandos

O `/lista` abre uma mensagem só, com um botão por produto e oito por página. Cada botão mostra o estado (🟢 tem, 🔴 esgotou, ⚠️ falha, ⏸️ pausada) e o preço. O toque transforma a mesma mensagem no cartão da peça, com os botões Checar, Histórico, Preço-alvo, Tamanhos, Pausar e Remover.

Os outros comandos fazem o mesmo que os botões: `/status`, `/historico`, `/checar`, `/alvo`, `/tamanhos`, `/pausar`, `/retomar` e `/remover`. Sem o número do produto, o robô mostra um botão para cada um. O `/cancelar` desiste de uma pergunta, e o `/ajuda` lista tudo. O robô manda essa lista ao Telegram uma vez por dia, para o menu da `/` mostrar os mesmos comandos.

## Histórico

O robô grava um registro quando muda o preço, a disponibilidade ou o estoque dos tamanhos vigiados, e um por dia mesmo sem mudança. A venda de outro tamanho não gera registro. A tela do histórico junta cada período sem mudança numa linha.
