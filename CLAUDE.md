# StockSniffer

Monitor pessoal de preço e estoque de roupas, rodando num Cloudflare Worker (plano grátis) com D1 e alertas no Telegram.

O contexto completo, as decisões e o plano em etapas estão em `docs/PROJETO.md`. O arquivo é local e fica fora do Git. Leia antes de começar qualquer tarefa e atualize quando uma decisão mudar algo nele.

## Como trabalhar

- Uma etapa por vez. Não avance sem o OK do dono do projeto.
- Siga as preferências de trabalho e de explicação da seção 2 do docs/PROJETO.md.
- Antes de entregar uma etapa, `npm run typecheck`, `npm test` e `npm run format:check` precisam passar. O CI roda os três em todo PR e na `main`.
- No fim de cada etapa, entregue o resumo do que mudou, como testar e uma mensagem de commit (Conventional Commits, em português). Não faça o commit.
- Comandos que publicam ou mexem em produção ficam com o dono: `git push`, `wrangler deploy`, `wrangler secret put`, `wrangler d1 create`, `setWebhook` e qualquer comando do Wrangler com `--remote` (como `d1 execute`, `d1 migrations apply` e o `npm run db:backup`). Mostre o comando, não rode. O deploy normal é do CD: push na `main` aplica as migrações (menos as destrutivas, que rodam na mão) e publica.
- Segredos ficam no `.dev.vars` (local) e nos secrets do Worker. Nunca em código, teste, log ou commit.
- Fixtures commitadas são versões reduzidas e anônimas do HTML (ou do JSON de dados da loja), sempre de uma peça que o dono não monitora. O `scripts/reduce-<módulo>-fixture.mjs` de cada módulo reduz e troca peça ("Produto de teste"), domínio (`loja.example`), foto, ids, preços, datas, SKU, cores e nome da loja, pelas regras do `scripts/fixture-rules.mjs`; o `test/scripts/fixture-rules.spec.ts` falha se sobrar valor que pareça real; o `scripts/anonymize-fixture.mjs`, com mapa local em `test/fixtures/raw/`, cobre o que sobrar. Sem nomes de clientes. O original completo fica em `test/fixtures/raw/`, que é ignorada.
- Código e identificadores em inglês. Mensagens do bot, commits e documentação em português, exceto o README.md, que é em inglês, e o SECURITY.md, que tem os dois idiomas. O README.pt-BR.md é a tradução, e os dois mudam juntos.
- O README fica curto. O detalhe vai em `docs/`: `COMPORTAMENTO.md` (prazos, alertas e conferências), `OPERACAO.md` (segredos, deploy, backup e vigia), `PUBLICAR.md` (guia para montar uma cópia) e `MODULO-DE-LOJA.md`. Mudou o comportamento, muda o documento no mesmo PR.
- Comentário no código traz o motivo escrito ali. Não cita o `docs/PROJETO.md`, seção, etapa nem versão ("v2.x"), que quem lê o repositório não tem como consultar. O `test/scripts/comments.spec.ts` falha se uma dessas aparecer.
- Textos em português passam pela skill `humanizers:humanizer-ptbr`. O README.md passa pela `humanizers:humanizer`.
- Nunca commite dados reais do monitoramento (produtos cadastrados, preços-alvo, SQL de cadastro manual). Exemplos em código, comentário, teste e print usam valores inventados, nunca o preço, os tamanhos ou o estoque de uma peça monitorada. Fixtures e testes podem usar qualquer produto da loja, não precisa ser um monitorado.

## Regras do código

- Dinheiro sempre em centavos inteiros.
- Datas gravadas em UTC, como milissegundos desde a época Unix (`INTEGER`, igual a `Date.now()`), e exibidas em `America/Sao_Paulo`.
- Funções que dependem da hora recebem `now` como parâmetro, para os testes controlarem o tempo.
- Toda requisição às lojas passa pelo `src/fetcher.ts`: `fetchPage` para a página, `photoExists` para saber se uma foto existe.
- O parse de cada loja é uma função pura (corpo da página para snapshot), testada com fixtures. O corpo é o HTML ou, quando o módulo tem `dataUrl`, o JSON de dados da loja (Shopify).

## Comandos

```sh
npm run dev               # wrangler dev
npm run dev:cron          # wrangler dev --test-scheduled
npm test                  # vitest run (Workers runtime local)
npm run typecheck         # tsc em src/ e test/
npm run format            # Prettier em tudo (format:check só confere)
npm run db:migrate:local  # aplica migrações no D1 local
npm run db:backup         # exporta o D1 de produção para local/ e testa a restauração (só o dono roda)
npm run cf-typegen        # regenera worker-configuration.d.ts
```

Rode `npm run cf-typegen` depois de mudar o `wrangler.jsonc` ou os nomes de variáveis no `.dev.vars.example`. O CI gera os tipos de novo antes do typecheck.
