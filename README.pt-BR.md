# StockSniffer

[![CI/CD](https://github.com/gustsoprani/StockSniffer/actions/workflows/ci-cd.yml/badge.svg)](https://github.com/gustsoprani/StockSniffer/actions/workflows/ci-cd.yml)

[English](README.md) | Português

O StockSniffer começou com uma calça esgotada que eu queria comprar. Às vezes a loja só avisa da reposição, ou de uma promoção surpresa, num grupo VIP ou num post do Instagram, e é fácil perder. Dá para se inscrever num aviso por e-mail, mas o que mais chega é propaganda da loja, e o e-mail da reposição passa sem você perceber.

Então fiz um robô para vigiar as páginas por mim. Ele passa nelas mais ou menos de meia em meia hora e me chama no Telegram quando o meu tamanho volta ou o preço cai.

Tem um usuário só, um chat só, e roda de graça na Cloudflare: um Worker, um Durable Object e um banco D1. Lê só o que um visitante anônimo vê, se apresenta em toda visita com o nome e o link desta página e, quando uma loja bloqueia, espera.

As mensagens são em português, porque as lojas são brasileiras. O código é em inglês, com comentários em português.

<p>
  <img src="docs/images/demo.gif" alt="Chat do Telegram: o link colado, o tamanho escolhido e os alertas que vieram depois" width="32%" align="top">
  <img src="docs/images/alert-restock.png" alt="Alerta no Telegram: calça de exemplo voltou ao estoque, última unidade" width="32%" align="top">
  <img src="docs/images/alert-price.png" alt="Alerta no Telegram: preço caiu 10% e chegou no preço-alvo" width="32%" align="top">
</p>

Peça e loja inventadas: o tamanho M volta com uma unidade só, depois o preço cai 10% e chega no meu alvo.

## O que ele faz

- Colo o link de um produto no chat. O robô mostra a foto, os preços e os tamanhos, e pergunta quais vigiar.
- Ele me avisa quando um tamanho volta, quando restam até duas unidades, quando o preço cai 3% ou mais e quando chega no meu preço-alvo.
- O `/lista` abre um painel com um botão por produto. Cada um abre um cartão, onde dá para checar na hora, ver o histórico, definir o preço-alvo ou pausar.
- Também fico sabendo de loja que fecha, link que para de funcionar e tamanho que some da página.
- Toda manhã o robô confere se está tudo em dia, e um vigia externo me manda e-mail se ele parar.

## Como funciona

```mermaid
flowchart LR
    TG[Telegram] -- webhook --> W[Worker]
    CRON[Cron, a cada minuto<br/>e diário às 9h] --> W
    W -- RPC --> DO[Checker<br/>Durable Object]
    DO -- fetchPage --> S[Páginas e JSON<br/>das lojas]
    DO --> D1[(D1)]
    DO -- alertas --> TG
    DO -- sinal a cada 10 min --> HC[healthchecks.io]
```

A cada minuto, o Durable Object pega até três links que estão na hora, em geral de lojas diferentes. Tira de cada página os preços e os tamanhos e compara com a leitura anterior para decidir o que mandar.

Há um módulo por plataforma de loja: Uoou, Nuvemshop, Shopify e Loja Integrada. Cada um serve para todas as lojas da plataforma, e o robô descobre pela página qual usar.

## O que as lojas me ensinaram

- Num teste saindo da Cloudflare, a Loja Integrada respondeu 403 ao User-Agent de um Chrome comum e deixou entrar o robô que diz o próprio nome.
- Pedi o Durable Object na América do Sul, e ele mora em Chicago. Algumas lojas Shopify mostram o preço na moeda de quem visita, então o robô confere se a página está em real antes de acreditar num salto grande de preço.
- Há loja que repõe o estoque criando o produto de novo: mesmo link, mesmos nomes de tamanho, ids novos. O robô lê essa página duas vezes antes de confiar nela.
- As páginas da Nuvemshop vêm de um cache. A cópia mais velha que já vi tinha 23,8 horas. Se ela tem mais de uma hora, o alerta diz de que horas é.

## Decisões

- As checagens rodam num Durable Object. No plano grátis, o Worker tem 10 ms de CPU por chamada, e checar uma página de 500 KB levou uns 6. O Durable Object tem 30 segundos.
- Cada link recebe uma visita de cada vez. O objeto atende outras chamadas enquanto espera uma página, então um toque em Checar poderia começar outra visita e repetir o alerta. Em vez disso, o toque espera a visita em andamento e mostra o resultado dela.
- Os módulos de loja são funções puras: entra a página, saem preços e tamanhos. Os testes usam páginas reais, reduzidas e com nomes, ids, preços e datas trocados.
- Leitura estranha precisa se repetir para valer. Se o preço cai pela metade ou o produto inteiro esgota de uma vez, o robô lê a página de novo dois ou três minutos depois.

## Limites

Três links por minuto dão no máximo 4.320 checagens por dia, o bastante para uns 90 links de meia em meia hora. No plano grátis, o D1 aceita 5 milhões de linhas lidas e 100 mil gravadas por dia. As leituras crescem com o histórico, então são o primeiro limite a vigiar.

## Publicar a sua cópia

O robô atende um chat só, então cada pessoa publica o seu. O passo a passo está em [docs/PUBLICAR.md](docs/PUBLICAR.md).

## Como rodar localmente

Precisa do Node.js 24 e de um token de bot, criado no [@BotFather](https://t.me/BotFather).

```sh
npm ci
cp .dev.vars.example .dev.vars   # preencha o token do bot, o id do seu chat e os secrets
npm run db:migrate:local
npm run dev
```

O Telegram não alcança a sua máquina e o cron não dispara sozinho, então chame os dois à mão, de outro terminal. As respostas chegam no seu chat, começando com `[teste]`.

```sh
# uma mensagem do seu chat; troque o update_id a cada vez
curl http://localhost:8787/telegram/webhook \
  -H "X-Telegram-Bot-Api-Secret-Token: <TELEGRAM_WEBHOOK_SECRET>" \
  -d '{"update_id":1,"message":{"message_id":1,"chat":{"id":<TELEGRAM_CHAT_ID>},"text":"/ajuda"}}'

# uma execução do cron
curl http://localhost:8787/cdn-cgi/local/scheduled
```

Os testes rodam no runtime dos Workers, com um D1 local, e não precisam de secret:

```sh
npm test
npm run typecheck
npm run format:check
```

## Documentação

- [docs/COMPORTAMENTO.md](docs/COMPORTAMENTO.md): os intervalos, os alertas e as conferências do robô
- [docs/OPERACAO.md](docs/OPERACAO.md): segredos, deploy, volta de versão, backup e o vigia externo
- [docs/MODULO-DE-LOJA.md](docs/MODULO-DE-LOJA.md): como acrescentar uma plataforma de loja

Para relatar um problema de segurança, veja o [SECURITY.md](SECURITY.md).

Planejado: vigiar o mesmo produto em várias lojas e dizer qual está mais barata.

Licença [MIT](LICENSE).
