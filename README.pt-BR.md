# StockSniffer

[![CI/CD](https://github.com/gustsoprani/StockSniffer/actions/workflows/ci-cd.yml/badge.svg)](https://github.com/gustsoprani/StockSniffer/actions/workflows/ci-cd.yml)

[English](README.md) | Português

Monitor pessoal de preço e estoque de lojas de roupa. Ele confere as páginas dos produtos de tempos em tempos e manda uma mensagem no Telegram quando o meu tamanho volta ao estoque, quando o preço cai ou quando a loja entra em promoção. Tudo roda no plano grátis da Cloudflare: um Worker, um Durable Object e um banco D1.

Fiz para uso próprio, para algumas lojas online brasileiras. As mensagens do bot e a maior parte dos comentários do código estão em português; os identificadores, em inglês.

## O que ele faz

- `/add <link>` no Telegram, ou só colar o link, mostra uma prévia do produto (foto, preços e tamanhos) e pergunta quais tamanhos monitorar. Um link de loja pode monitorar vários tamanhos, e o bot mostra cada um com o próprio estoque. Peça vendida num tamanho só, como um boné, pula a pergunta do tamanho. Se a loja estiver bloqueando o robô, a resposta vem com o botão "Tentar de novo", que faz uma visita por toque.
- O `/tamanhos` troca os tamanhos vigiados de uma peça e mantém o histórico e o preço-alvo. Colar o link de uma peça já cadastrada oferece a mesma troca, mesmo que o link seja diferente (com variante, dentro de uma coleção, com ou sem `www`) ou que a loja tenha renomeado a peça.
- Cada link é checado mais ou menos a cada 30 minutos, mesmo com o meu tamanho esgotado. Com estoque baixo, o intervalo cai para 10 minutos. As falhas vão espaçando as tentativas até 6 horas. Um bloqueio põe a loja inteira em espera, e o agendador não checa nenhum link dela até a espera acabar. O `/checar` e o botão de checar do painel visitam a loja mesmo assim, e uma resposta tira a loja da espera. A espera começa em 30 minutos (uma hora na Shopify, em que algumas lojas respondem com uma página anti-robô) e dobra a cada bloqueio seguido, até 2 horas. Um 429 com `Retry-After` espera pelo menos o tempo que a loja pede, até 6 horas. O robô também checa a página inicial da loja quando suspeita que ela fechou e enquanto ela está fechada. Se essa página não parece a de uma loja aberta, ele lê também uma peça da loja, e a peça que abre basta para dar a loja como aberta. Se a página inicial bloqueia o robô e a peça não abre, a loja fechada entra em espera do mesmo jeito. Na loja aberta, só a próxima checagem da página inicial espera, e os links seguem no horário deles.
- Alertas: preço-alvo atingido, queda de pelo menos 3% em relação ao preço do último aviso (quedas pequenas somam, a promoção aparece junto, e um preço que fica uma semana acima dele vira a nova referência), tamanho de volta ao estoque, estoque baixo (com vários tamanhos, o que tem mais unidades precisa estar baixo), link falhando três vezes seguidas (por causa da página, da rede ou de um erro do próprio robô), e loja que fecha ou reabre. Um bloqueio não avisa na hora, porque os bloqueios vão e voltam ao longo do dia. Quando uma loja bloqueia o robô e passa mais de 12 horas sem nenhuma leitura, sai uma mensagem sem som sobre ela.
- Se o meu tamanho fica dois dias fora da página, quase sempre porque a loja trocou o nome dele, o bot manda um aviso só, com os tamanhos que a página mostra agora. Tocar num deles troca o tamanho do link; "Manter" deixa como está.
- Uma leitura que não bate com a anterior (nenhum tamanho em comum, ou os mesmos tamanhos com outros ids de variante) não gera alerta, não grava nada e não conta como falha, porque a página abriu. Na terceira seguida, a leitura nova vira a base e o bot avisa, com os botões de tamanho se o meu tamanho saiu da grade nova. Com ids novos, a segunda leitura vem dois a três minutos depois e já basta se mostrar os mesmos, porque algumas lojas recriam o produto na reposição. Um erro de rede ou um bloqueio entre as duas leituras não descarta a primeira. Um salto grande (o preço caindo pela metade ou dobrando, ou a peça inteira esgotando com o meu tamanho disponível) só vale se uma segunda leitura, 2 a 3 minutos depois, mostrar o mesmo. Se ela mostrar outro salto, o robô espera duas leituras seguidas iguais, por até uma hora, e depois fica com a do momento.
- Se o Telegram não aceita um alerta, a checagem mantém o estado antigo, e a próxima vê a mesma mudança e tenta de novo. Essa próxima vem mais cedo: 2, 4, 8, 16 e 32 minutos depois, nunca depois do intervalo normal e nunca antes da espera que o Telegram pede quando limita o envio do bot. Se o motivo do alerta acaba antes de ele sair (o tamanho voltou e esgotou de novo), o robô guarda o que era e quando foi, e a conferência diária conta.
- Uma conferência diária às 9h (horário de Brasília) só manda mensagem quando algo está errado: um link que o agendador parou de checar, uma loja fechada que ele parou de visitar, um alerta que não saiu depois de cinco tentativas, que ficou preso porque a loja fechou ou bloqueou o robô, ou que perdeu o motivo antes de sair, uma loja que o robô não consegue ler há mais de 12 horas, visitas que param sempre num erro do próprio robô, uma página que continua falhando um dia depois do alerta dela, um link que redireciona enquanto a página inicial da loja não responde (aí o robô não sabe se a loja fechou), ou o Telegram sem conseguir entregar ao webhook. Na segunda, ela manda no lugar um resumo semanal, com as mudanças de preço e estoque da semana, a última checagem de cada loja e os problemas, se houver. Sem problema nenhum, o resumo sai sem som. Se a conferência para num erro ou o Telegram não aceita a mensagem, o robô tenta de novo de hora em hora, e o resumo que não saiu na segunda ainda sai como resumo na terça. O primeiro resumo de cada mês lembra de fazer o backup do banco.
- Às vezes a loja responde com uma cópia da página tirada do cache. Quando a cópia tem mais de uma hora, o cartão da peça e os alertas dizem de que horas ela é.
- A cada 10 minutos o robô chama um vigia externo ([healthchecks.io](https://healthchecks.io)), que me manda e-mail se as chamadas pararem por uma hora. A chamada vai como falha quando duas conferências seguidas acham um link que ninguém visita, um alerta que não sai, três visitas seguidas ao mesmo link ou à mesma loja paradas por um erro do robô, uma conferência diária que falhou mais de uma vez ou que o Telegram recusou a última mensagem do robô, então fico sabendo mesmo que o problema seja o Telegram. Ela leva só contagens, nunca o nome de uma loja ou peça.
- O `/lista` abre uma mensagem só, que funciona como painel: um botão por produto, com um símbolo para o estado e o preço, oito por página. O toque num deles transforma a mesma mensagem no cartão da peça, com botões para checar, ver o histórico, definir o preço-alvo, trocar os tamanhos, pausar e remover. O histórico é uma tabela, com uma linha para cada período sem mudança.
- Algumas lojas da Shopify mostram o preço na moeda de quem visita, e o robô visita dos Estados Unidos. Ele confere a moeda da página no `/add` e antes de aceitar um salto grande de preço, e preço que não está em real conta como checagem com falha. Quando a página não abre ou não diz a moeda, o salto espera até uma hora por uma que diga. Depois disso ele vale, e o alerta diz que a moeda não foi conferida. A prévia do `/add` também diz.
- Outros comandos: `/status`, `/historico`, `/checar`, `/alvo`, `/pausar`, `/retomar`, `/remover`, `/ajuda`. O robô manda a lista do `/ajuda` ao Telegram uma vez por dia, e o menu da `/` mostra os mesmos comandos.

Planejado: monitorar o mesmo produto em várias lojas, com alerta quando uma delas for a mais barata. O banco já tem as tabelas para isso, mas o `/add` ainda cria um produto novo para cada link.

## Prints

Alertas como chegam no Telegram, enviados com dados de exemplo pela rota de teste `POST /dev/telegram`:

<p>
  <img src="docs/images/alert-price.png" alt="Alerta de queda de preço, preço-alvo e promoção" width="36%">
  <img src="docs/images/alert-restock.png" alt="Alerta de volta ao estoque" width="24%">
  <img src="docs/images/alert-store.png" alt="Alertas de link com problema, loja fechada e loja reaberta" width="36%">
</p>

## Arquitetura

```mermaid
flowchart LR
    TG[Telegram] -- webhook --> W[Worker]
    CRON[Cron, a cada minuto<br/>e diário às 9h] --> W
    W -- RPC --> DO[Checker<br/>Durable Object]
    DO -- fetchPage --> S[Páginas e JSON<br/>das lojas]
    DO --> D1[(D1)]
    W --> D1
    DO -- alertas --> TG
    DO -- sinal a cada 10 min --> HC[healthchecks.io]
```

O Worker faz pouco. Responde o `/health`, confere os webhooks do Telegram (um cabeçalho secreto e o id do meu chat) e repassa os updates e o cron para o Durable Object `Checker`. O Telegram manda o mesmo update de novo quando a resposta demora, o que pode acontecer no `/add`, ou quando a entrega falha, então o checker guarda o id de cada update no D1 e roda o comando uma vez só. A cada cron, o checker pega até três links que estão na hora, busca as páginas, lê cada uma com o módulo da loja, grava o snapshot e decide quais alertas mandar.

## Decisões

**As checagens e os comandos do bot rodam num Durable Object.** No plano grátis, cada chamada ao Worker tem 10 ms de CPU. A primeira checagem num isolate novo levou cerca de 6 ms no perfil, quase tudo para ler uma página de produto de 500 KB, o que deixa pouca folga. Uma chamada ao Durable Object tem 30 s. O Worker só repassa o cron e os updates do Telegram e não lê página nenhuma. O objeto é criado com `locationHint: 'sam'`, mas a dica não leva o objeto para a América do Sul: o log mostra que ele roda em Chicago (ORD), e as páginas das lojas são buscadas de lá.

**Uma visita por link de cada vez.** Um Durable Object atende outras chamadas enquanto espera um `fetch`, então um toque em Checar podia cair no meio da checagem que o cron já estava fazendo, e o mesmo alerta sairia duas vezes. O checker guarda as visitas em andamento na memória, e quem pede uma que já começou espera o resultado dela.

**Um módulo por plataforma de loja.** As lojas que eu acompanho usam plataformas prontas de e-commerce, então um módulo serve para todas as lojas da mesma plataforma. Hoje são quatro:

| Módulo          | Lê                                                              | Observações                                                  |
| --------------- | --------------------------------------------------------------- | ------------------------------------------------------------ |
| `uoou`          | o HTML da página do produto                                     | estoque exato por tamanho                                    |
| `nuvemshop`     | o atributo `data-variants` do bloco do produto no HTML          | o preço pode mudar por tamanho                               |
| `shopify`       | o JSON público `/products/<handle>.js`, pelo `dataUrl` opcional | sem quantidade em estoque; reconhece loja fechada com senha  |
| `lojaintegrada` | um bloco `acoes-produto` por tamanho no HTML                    | sem quantidade em estoque; uma grade de tamanhos por produto |

Uma loja nova é reconhecida pela página (`detect`) durante o `/add` e fica gravada com o módulo que a reconheceu.

**O parse é uma função pura.** Cada módulo transforma o corpo da página num snapshot. Os testes usam cópias reduzidas de páginas reais (`test/fixtures/`), com nomes, ids, preços e datas trocados por valores inventados. Toda requisição às lojas passa pelo `src/fetcher.ts`, que cuida do tempo limite, dos redirecionamentos, do limite de 5 MB por resposta e do user agent. Nesse user agent o robô se identifica (`StockSniffer/1.0` e o link deste repositório) e não se passa por navegador. Num teste saindo da Cloudflare, todas as plataformas aceitaram, e uma delas recusou com 403 o user agent de um Chrome comum.

**Sem biblioteca de validação.** O Zod estava na primeira versão. O perfil mostrou que ele custava cerca de 1,7 ms de CPU por checagem, uma fatia grande dos 10 ms, então os parsers e o webhook passaram a ler à mão só os campos que usam. Um campo ausente ou estranho lança um `ParseError` com o nome dele.

**Dinheiro em centavos inteiros, datas em milissegundos UTC.** Preço nunca passa por ponto flutuante. As datas são gravadas como o `Date.now()` e exibidas em `America/Sao_Paulo`. As funções que dependem da hora recebem `now` como parâmetro, e assim os testes controlam o tempo.

**Snapshot só quando algo muda.** A checagem grava um snapshot quando muda o preço, a disponibilidade ou o conjunto de tamanhos disponíveis, ou uma vez por dia. Isso deixa as gravações no D1 bem abaixo do limite grátis.

## Limites e capacidade

| Recurso          | Limite                       | Uso                                                             |
| ---------------- | ---------------------------- | --------------------------------------------------------------- |
| Checagens        | 3 por execução, 1 por minuto | cerca de 4.320 por dia                                          |
| Links de loja    |                              | cerca de 90 com uma checagem a cada 30 minutos                  |
| Leituras no D1   | 5 milhões de linhas por dia  | crescem com o histórico de preços; é o primeiro limite a vigiar |
| Gravações no D1  | 100 mil linhas por dia       | baixas, por causa da regra do snapshot                          |
| Pacote do Worker | 64 MiB sem compressão        | cerca de 245 KB, 64 KB comprimido                               |

## Como rodar localmente

Precisa do Node.js 24 e de um token de bot do Telegram, criado no [@BotFather](https://t.me/BotFather).

```sh
npm ci
cp .dev.vars.example .dev.vars   # preencha o token do bot, o id do chat e os secrets
npm run db:migrate:local
npm run dev                      # wrangler dev
npm run dev:cron                 # o mesmo, com uma rota local para disparar o cron na mão
```

Com `DEV_ROUTES=1`, como no arquivo de exemplo, toda mensagem começa com `[teste]`, porque o bot local pode dividir o chat com o de produção.

Os testes rodam dentro do runtime dos Workers, com um D1 local, pelo `@cloudflare/vitest-plugin`. Não precisam de nenhum secret.

```sh
npm test
npm run typecheck
npm run format:check
```

## Vigia e backup

Os dois são opcionais e só fazem sentido em produção.

Para o vigia externo, crie um check no healthchecks.io com período de 10 minutos e tolerância de 1 hora, e grave a URL dele como secret com `npx wrangler secret put HEALTHCHECK_URL`. Sem o secret, o robô não chama nada.

O `npm run db:backup` exporta o D1 de produção para `local/`, que o Git ignora, restaura o arquivo num banco local vazio e mostra quantas linhas voltaram. O Time Travel do próprio D1 só volta 7 dias no plano grátis.

## CI/CD

O [`.github/workflows/ci-cd.yml`](.github/workflows/ci-cd.yml) roda em todo PR e em todo push na `main`: typecheck, Prettier, testes e um `wrangler deploy --dry-run`, que pega erro de build e mostra o tamanho do pacote. O limite de 64 MiB só é cobrado pela Cloudflare no deploy de verdade.

O push na `main` também publica, no ambiente `production`, que guarda os secrets da Cloudflare e só aceita a `main`. Antes do deploy, o job lista as migrações já aplicadas no D1 remoto e roda o [`scripts/check-migrations.mjs`](scripts/check-migrations.mjs). Uma migração pendente com `DROP`, `DELETE`, `TRUNCATE`, `RENAME`, `UPDATE` ou `REPLACE` trava o deploy e é aplicada na mão. Nas outras, o job mostra um marcador do Time Travel do D1, aplica as migrações e só então publica o Worker, com o commit na tag da versão.

## Como criar um módulo de loja

1. Salve a página de um produto que você não monitora (ou o JSON de produto da loja) em `test/fixtures/raw/`, que o Git ignora.
2. Reduza para uma fixture pequena, só com o que o parser lê, e troque nomes, ids, preços e datas (veja `scripts/reduce-*-fixture.mjs` e `scripts/fixture-rules.mjs`). Um teste falha se a fixture ainda tiver um valor que pareça real.
3. Escreva `src/stores/<plataforma>.ts` implementando o `StoreAdapter` de [`src/stores/types.ts`](src/stores/types.ts): `isProductPage`, `productKey`, `parse` e, se precisar, `detect`, `dataUrl`, `priceCurrency`, `detectClosed`, `soldOutIntervalMs`, `checkIntervalMs` e `blockWaitMs`.
4. Acrescente o módulo ao `ADAPTERS` em [`src/stores/registry.ts`](src/stores/registry.ts) e escreva os testes em `test/stores/`.

O bot só vê o que um visitante anônimo vê. Os módulos nunca usam conta, token ou convite de loja.

## Licença

[MIT](LICENSE)
