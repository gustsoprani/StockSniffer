# Operação

Como publicar, vigiar e recuperar o robô. O `wrangler deploy`, o `wrangler rollback`, o `wrangler secret put` e todo comando com `--remote` ou `time-travel` mexem na produção. Os comandos daqui são para bash; no Windows, o Git Bash serve.

## O que está no ar

- o Worker, com dois crons: `* * * * *` (agendador) e `0 12 * * *` (conferência das 9h, no horário de Brasília)
- o Durable Object `Checker`, que visita as lojas, roda os comandos do bot e manda os alertas
- o banco D1, ligado ao Worker como `DB`
- o webhook do Telegram, em `/telegram/webhook`

O `GET /health` responde `{"ok":true}` e só mostra que o Worker está no ar. Quem diz se as checagens andam é o vigia externo.

## Segredos

| Nome                      | Onde fica                       | Para quê                                                                 |
| ------------------------- | ------------------------------- | ------------------------------------------------------------------------ |
| `TELEGRAM_TOKEN`          | Worker                          | token do bot, do @BotFather                                              |
| `TELEGRAM_CHAT_ID`        | Worker                          | o único chat que o bot atende                                            |
| `TELEGRAM_WEBHOOK_SECRET` | Worker                          | mostra que a chamada veio do Telegram; tem pelo menos 32 caracteres      |
| `HEALTHCHECK_URL`         | Worker, opcional                | endereço do vigia externo                                                |
| `DEV_TOKEN`               | Worker, só durante um teste     | abre as rotas `/dev/*`; tem pelo menos 32 caracteres                     |
| `CLOUDFLARE_API_TOKEN`    | ambiente `production` do GitHub | deploy; precisa de Workers Scripts Edit, D1 Edit e Account Settings Read |
| `CLOUDFLARE_ACCOUNT_ID`   | ambiente `production` do GitHub | a conta do deploy                                                        |

Grave os do Worker com `npx wrangler secret put <NOME>`. Para rodar no computador, os mesmos nomes vão no `.dev.vars`, que o Git ignora; o modelo é o [`.dev.vars.example`](../.dev.vars.example). O `HEALTHCHECK_URL` fica fora dele: com o endereço no computador, o robô local diria ao vigia que o de produção está vivo.

Trocar o `TELEGRAM_WEBHOOK_SECRET` pede um novo registro do webhook com o mesmo valor:

```sh
read -rsp "Token do bot: " TOKEN; echo
read -rsp "Segredo do webhook: " SECRET; echo
curl "https://api.telegram.org/bot$TOKEN/setWebhook" \
  --data-urlencode "url=https://<worker>.<subdominio>.workers.dev/telegram/webhook" \
  --data-urlencode "secret_token=$SECRET"
```

## Publicação

O [`ci-cd.yml`](../.github/workflows/ci-cd.yml) roda em todo PR e em todo push na `main`: tipos do Worker, typecheck, Prettier, testes e um `wrangler deploy --dry-run`, que pega erro de build e mostra o tamanho do pacote (uns 250 KB, e o limite da Cloudflare é de 64 MiB).

O push na `main` também publica, no ambiente `production` do GitHub, que guarda os segredos da Cloudflare e só aceita a `main`. O job faz, nesta ordem:

1. lista as migrações já aplicadas no banco remoto
2. passa as pendentes pela trava do [`scripts/check-migrations.mjs`](../scripts/check-migrations.mjs)
3. mostra no log um marcador do Time Travel e aplica as migrações, se houver alguma
4. publica o Worker, com o commit na tag da versão

As migrações vão antes porque o código novo pode depender delas.

### Migração destrutiva

A trava barra o deploy quando uma migração pendente tem `DROP`, `DELETE`, `TRUNCATE`, `RENAME`, `UPDATE` ou `REPLACE`. Comentário, texto entre aspas e o `ON DELETE` ou `ON UPDATE` de uma chave estrangeira não contam. Aplique essa migração à mão e depois rode o job de novo:

```sh
npm run db:backup
npx wrangler d1 time-travel info DB            # anote o marcador
npx wrangler d1 migrations apply DB --remote
```

## Voltar uma versão

```sh
npx wrangler versions list                     # as últimas versões, com o commit na tag
npx wrangler rollback <id-da-versao>
```

O `rollback` troca só o código. O banco fica como está, então confira antes se a versão antiga entende as colunas e os valores que a nova gravou. O próximo push na `main` publica por cima.

## Backup

O `npm run db:backup` exporta o banco de produção para `local/`, que o Git ignora, restaura o arquivo num banco local vazio e mostra quantas linhas voltaram. O arquivo tem os produtos e os preços-alvo, então guarde a cópia de reserva num lugar privado. O primeiro resumo de cada mês lembra dele.

Enquanto o export roda, o D1 não atende outras consultas. Uma checagem que caia nesses segundos falha e volta à fila sozinha.

### Restaurar o banco

Até 7 dias atrás, com o Time Travel do D1:

```sh
npx wrangler d1 time-travel restore DB --timestamp=2026-01-31T12:00:00Z
npx wrangler d1 time-travel restore DB --bookmark=<marcador>
```

Mais antigo que isso, pelo arquivo do backup. Ele cria as tabelas, então só entra num banco vazio:

```sh
npx wrangler d1 create stock-sniffer-2
npx wrangler d1 execute stock-sniffer-2 --remote --file local/backup-<data>.sql
```

Depois troque o `database_name` e o `database_id` no [`wrangler.jsonc`](../wrangler.jsonc) e publique.

## Vigia externo

A conferência das 9h roda no próprio robô e avisa pelo Telegram, então ela fica muda quando um dos dois para. O [healthchecks.io](https://healthchecks.io) cobre esse caso: o robô chama o endereço dele a cada 10 minutos, e o e-mail sai se as chamadas pararem ou vierem como falha.

Crie um check com período de 10 minutos e tolerância de 1 hora e grave o endereço dele:

```sh
npx wrangler secret put HEALTHCHECK_URL
```

Sem esse segredo, o robô não chama nada. O e-mail de falha sai uma vez só, então vale ligar também o lembrete diário, em Account Settings, Email Reports.

## Onde olhar quando algo falha

O log fica no painel da Cloudflare, em Observability, e o `npx wrangler tail` mostra as linhas na hora. Os campos servem de filtro.

| `message`       | O que registra                                                                                    |
| --------------- | ------------------------------------------------------------------------------------------------- |
| `checagem`      | uma visita a um link: `sourceId`, `outcome`, `nextCheckInMin` e o `origin` (`cron`, `bot`, `dev`) |
| `loja`          | uma visita à página inicial: `storeId`, `verdict` e `change`                                      |
| `alerta`        | uma mensagem mandada: `types` e, se ela não saiu, `error`                                         |
| `resumo`        | a conferência das 9h: `sent` e `problems`                                                         |
| `sinal de vida` | um problema achado na conferência de 10 em 10 minutos, ou a chamada ao vigia que falhou           |
| `erro do robô`  | a visita que parou num erro do código ou do banco, com o `stack`                                  |

Se o bot não responde, o `getWebhookInfo` do Telegram diz o motivo no `last_error_message`. Um 401 ali quer dizer que o segredo do webhook não bate. Sem erro nenhum, confira o `TELEGRAM_CHAT_ID`, porque o bot ignora calado as mensagens de outro chat.

## Teste à mão

Com o `npm run dev` rodando, o cron não dispara sozinho. De outro terminal:

```sh
curl http://localhost:8787/cdn-cgi/local/scheduled                       # o agendador
curl "http://localhost:8787/cdn-cgi/local/scheduled?cron=0+12+*+*+*"     # a conferência das 9h
```

O [README](../README.pt-BR.md#como-rodar-localmente) mostra como mandar uma mensagem ao bot local.

As rotas `/dev/*` só existem com `DEV_ROUTES=1` e pedem o `DEV_TOKEN`:

| Rota                   | O que faz                                                                                      |
| ---------------------- | ---------------------------------------------------------------------------------------------- |
| `POST /dev/telegram`   | manda um exemplo de cada alerta e do painel, com dados inventados; `?photo=<url>` troca a foto |
| `POST /dev/check/<id>` | checa um link                                                                                  |
| `POST /dev/store/<id>` | visita a página inicial de uma loja                                                            |
| `POST /dev/run`        | roda o agendador, como o cron                                                                  |
| `POST /dev/resumo`     | roda a conferência das 9h com o resumo da semana, em qualquer dia                              |

```sh
curl -X POST http://localhost:8787/dev/telegram -H "Authorization: Bearer <DEV_TOKEN>"
```

Em produção elas respondem 404. Para um teste lá, grave o `DEV_TOKEN` e publique com `npx wrangler deploy --var DEV_ROUTES:1`, que liga as rotas até o próximo deploy.
