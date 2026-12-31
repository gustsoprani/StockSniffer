# Publicar a sua cópia

O robô atende um chat só, então quem quiser usar publica o seu. O plano grátis da Cloudflare basta.

Precisa de uma conta na [Cloudflare](https://dash.cloudflare.com/sign-up), uma no Telegram, Git e Node.js 24. Os comandos são para bash; no Windows, use o Git Bash, que vem com o Git. Troque pelo seu o que aparece entre `<` e `>`.

## O que muda na sua cópia

| O quê                 | Onde                                                    | O que fazer                                                       |
| --------------------- | ------------------------------------------------------- | ----------------------------------------------------------------- |
| Link no User-Agent    | `USER_AGENT` em [`src/config.ts`](../src/config.ts)     | troque pelo endereço do seu repositório, antes da primeira visita |
| Id do banco           | `database_id` em [`wrangler.jsonc`](../wrangler.jsonc)  | troque no passo 3                                                 |
| Nome do Worker        | `name` em [`wrangler.jsonc`](../wrangler.jsonc)         | pode ficar igual, se a conta não tiver outro `stock-sniffer`      |
| Idioma, fuso e moeda  | português, `America/Sao_Paulo` e real, em vários pontos | aceite, ou mude no código                                         |
| Plataformas das lojas | Uoou, Nuvemshop, Shopify e Loja Integrada               | outra plataforma pede um [módulo novo](MODULO-DE-LOJA.md)         |

O User-Agent é como a loja sabe quem está visitando. Com o endereço deste repositório, uma reclamação sobre o seu robô chegaria a mim.

### Se a conta já tem um StockSniffer

O `wrangler deploy` publica por cima de um Worker de mesmo nome sem perguntar. Para ter uma segunda cópia na mesma conta, use outra pasta e troque também o `name` e o `database_name` do `wrangler.jsonc`, por exemplo para `stock-sniffer-teste`. Nos comandos abaixo, use esse nome no lugar de `stock-sniffer`. Cada cópia ocupa dois dos cinco crons do plano grátis.

## 1. Baixe e teste

Se quiser o deploy automático do passo 8, faça um fork e baixe o seu. Sem ele, dá para baixar este repositório direto.

```sh
git clone https://github.com/<você>/StockSniffer.git
cd StockSniffer
npm ci
npm test
```

Agora troque o link do `USER_AGENT`.

## 2. Crie o bot

1. No Telegram, mande `/newbot` para o [@BotFather](https://t.me/BotFather) e responda às perguntas. Ele devolve o token. Quem tem o token controla o bot, então não o deixe em arquivo que vá para o Git.
2. Abra o bot novo e mande um "oi".
3. Descubra o id do seu chat, que é o número em `"chat":{"id":...}`:

```sh
read -rsp "Token do bot: " TOKEN; echo
curl "https://api.telegram.org/bot$TOKEN/getUpdates"
```

O `read -s` não mostra o que você cola. Deixe este terminal aberto, porque o passo 6 usa o `$TOKEN` de novo.

## 3. Crie o banco

```sh
npx wrangler login
npx wrangler d1 create stock-sniffer
```

Se o Wrangler oferecer para mexer na configuração, responda que não: ela já tem a entrada do banco. Troque só o `database_id` do `wrangler.jsonc` pelo que ele mostrou e crie as tabelas:

```sh
npx wrangler d1 migrations apply DB --remote
```

## 4. Publique

```sh
npx wrangler deploy
curl https://stock-sniffer.<seu-subdomínio>.workers.dev/health
```

Se a conta ainda não tem um subdomínio `workers.dev`, o Wrangler pede para escolher um. O endereço do Worker sai no fim do deploy, e o `/health` responde `{"ok":true}`. Nos segundos depois do primeiro deploy, ele ainda pode dar 404 com `error code: 1042`. Espere um pouco e tente de novo.

## 5. Grave os segredos

O primeiro comando gera o segredo do webhook. Copie o valor, que volta no passo 6.

```sh
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
npx wrangler secret put TELEGRAM_TOKEN
npx wrangler secret put TELEGRAM_CHAT_ID
npx wrangler secret put TELEGRAM_WEBHOOK_SECRET
```

## 6. Ligue o webhook

```sh
read -rsp "Segredo do webhook: " SECRET; echo
curl "https://api.telegram.org/bot$TOKEN/setWebhook" \
  --data-urlencode "url=https://stock-sniffer.<seu-subdomínio>.workers.dev/telegram/webhook" \
  --data-urlencode "secret_token=$SECRET"
curl "https://api.telegram.org/bot$TOKEN/getWebhookInfo"
```

A resposta do `getWebhookInfo` só tem `last_error_message` se algo deu errado. Com o webhook ligado, o `getUpdates` para de funcionar.

## 7. Cadastre a primeira peça

1. Mande `/ajuda` para o bot.
2. Cole o link de uma peça, marque um tamanho disponível e toque em Pular quando ele perguntar o preço-alvo.
3. Para ver um alerta sem esperar a loja mudar, mande `/alvo 1` com um valor acima do preço atual, como `/alvo 1 300`. Depois abra a peça no `/lista` e toque em Checar. Chega um "Chegou no preço-alvo".
4. Ponha o alvo de verdade com o mesmo comando.

O menu que aparece ao digitar `/` é gravado na conferência das 9h, então ele só chega na manhã seguinte. Os comandos já funcionam antes disso.

## 8. Opcional: deploy pelo GitHub

Com isto, cada push na `main` do seu fork testa, aplica as migrações e publica. Os detalhes estão em [OPERACAO.md](OPERACAO.md#publicação).

1. Na Cloudflare, crie um token de API com as permissões Workers Scripts Edit, D1 Edit e Account Settings Read, só para a sua conta.
2. No fork, em Settings, Environments, crie o ambiente `production` e limite os branches a `main`.
3. Grave nesse ambiente os segredos `CLOUDFLARE_API_TOKEN` e `CLOUDFLARE_ACCOUNT_ID`.
4. Na aba Actions, ative os workflows, que o GitHub desliga em todo fork.

## 9. Opcional: vigia externo

Se o robô parar, ele não tem como avisar pelo Telegram. No [healthchecks.io](https://healthchecks.io), crie um check com período de 10 minutos e tolerância de 1 hora e grave o endereço dele:

```sh
npx wrangler secret put HEALTHCHECK_URL
```

Cada cópia precisa do seu check. Com um só para duas, a que está viva esconde a que parou.

## Se travar

- O bot não respondeu à primeira mensagem: os segredos do passo 5 levam alguns segundos para valer. Mande de novo.
- O bot não responde e o `getWebhookInfo` mostra 401: o segredo do passo 6 não é o do passo 5.
- O bot não responde e não há erro nenhum: confira o `TELEGRAM_CHAT_ID`. O robô ignora calado as mensagens de outro chat.
- O link não é reconhecido: a loja usa uma plataforma sem módulo.

Backup, volta de versão e o que olhar no log estão em [OPERACAO.md](OPERACAO.md).

## Apagar a cópia

Confira o nome antes de rodar. O banco vai junto com as peças e o histórico, e nenhum dos dois comandos tem volta.

```sh
npx wrangler delete --name stock-sniffer
npx wrangler d1 delete stock-sniffer
curl "https://api.telegram.org/bot$TOKEN/deleteWebhook"
```
