# StockSniffer

[![CI/CD](https://github.com/gustsoprani/StockSniffer/actions/workflows/ci-cd.yml/badge.svg)](https://github.com/gustsoprani/StockSniffer/actions/workflows/ci-cd.yml)

English | [Português](README.pt-BR.md)

StockSniffer started with a sold-out pair of pants I wanted to buy. Stores sometimes announce a restock, or a surprise sale, only in a VIP group or an Instagram post, and that is easy to miss. You can sign up for an email alert, but what you get is mostly ads, and the restock email slips by unnoticed.

So I wrote a bot to watch the product pages for me. It visits them about every half hour and messages me on Telegram when my size is back or the price drops.

It has one user and one chat, and it runs for free on Cloudflare: a Worker, a Durable Object and a D1 database. It reads only what an anonymous visitor sees, signs every visit with its name and a link to this page, and waits when a store blocks it.

The bot speaks Portuguese, because the stores are Brazilian. The code is in English, with comments in Portuguese.

<p>
  <img src="docs/images/demo.gif" alt="Telegram chat: a pasted link, the size picked, and the alerts that follow" width="32%" align="top">
  <img src="docs/images/alert-restock.png" alt="Telegram alert: sample pants back in stock, last unit" width="32%" align="top">
  <img src="docs/images/alert-price.png" alt="Telegram alert: price down 10%, target price reached" width="32%" align="top">
</p>

A made-up product in a made-up store: size M comes back with one unit left, then the price falls 10% and reaches my target. Pix is Brazil's instant payment system, and many stores charge less for it.

## What it does

- I paste a product link in the chat. The bot shows the photo, prices and sizes, and asks which sizes to watch.
- It messages me when a size comes back, when there are two or fewer left, when the price drops 3% or more, and when it reaches my target.
- `/lista` (list) opens a panel with one button per product. Each button opens a card where I can check the page now, see the price history, set a target or pause the product.
- I also hear about a store that closes, a link that stops working and a size that disappears from the page.
- Every morning the bot checks itself, and an outside monitor emails me if it stops running.

## How it works

```mermaid
flowchart LR
    TG[Telegram] -- webhook --> W[Worker]
    CRON[Cron, every minute<br/>and daily at 9:00] --> W
    W -- RPC --> DO[Checker<br/>Durable Object]
    DO -- fetchPage --> S[Store pages<br/>and JSON]
    DO --> D1[(D1)]
    DO -- alerts --> TG
    DO -- ping every 10 min --> HC[healthchecks.io]
```

Every minute, the Durable Object takes up to three links that are due, normally from different stores. It turns each page into prices and sizes and compares them with the last reading to decide what to send.

There is one module per store platform: Uoou, Nuvemshop, Shopify and Loja Integrada. Each covers every store on its platform, and the bot picks the right one from the page.

## What the stores taught me

- In a test from Cloudflare's network, Loja Integrada answered 403 to a regular Chrome user agent and let in the bot that gives its own name.
- I asked for the Durable Object in South America, and it lives in Chicago. Some Shopify stores show prices in the visitor's currency, so the bot checks that the page is in reais before it believes a big price jump.
- Some stores restock by creating the product again: same link, same size names, new ids. The bot reads that page a second time before trusting it.
- Nuvemshop pages come from a cache. The oldest copy I have seen was 23.8 hours old. When a copy is more than an hour old, the alert says what time it is from.

## Design decisions

- Checks run in a Durable Object. A free Worker gets 10 ms of CPU per call, and checking a 500 KB product page took about 6. A Durable Object gets 30 seconds.
- Each link gets one visit at a time. The object answers other calls while it waits for a page, so a tap on the check button could start a second visit and send the same alert twice. The tap waits for the visit in progress instead, and shows its result.
- Store modules are pure functions: page in, prices and sizes out. The tests feed them real pages, cut down and with names, ids, prices and dates replaced.
- An odd reading has to repeat before it counts. If the price falls by half or the whole product sells out at once, the bot reads the page again two or three minutes later.

## Limits

Three links a minute is at most 4,320 checks a day, enough for about 90 links every half hour. On the free plan, D1 allows 5 million rows read and 100,000 written a day. Reads grow with the price history, so they are the first limit to watch.

## Publish your own copy

The bot answers a single chat, so each person runs their own. The steps are in [docs/PUBLICAR.md](docs/PUBLICAR.md), in Portuguese.

## Running locally

You need Node.js 24 and a bot token from [@BotFather](https://t.me/BotFather).

```sh
npm ci
cp .dev.vars.example .dev.vars   # fill in the bot token, your chat id and the secrets
npm run db:migrate:local
npm run dev
```

Telegram can't reach your machine and the cron doesn't fire locally, so trigger both by hand from another terminal. The replies arrive in your chat, starting with `[teste]`.

```sh
# a message from your chat; use a new update_id each time
curl http://localhost:8787/telegram/webhook \
  -H "X-Telegram-Bot-Api-Secret-Token: <TELEGRAM_WEBHOOK_SECRET>" \
  -d '{"update_id":1,"message":{"message_id":1,"chat":{"id":<TELEGRAM_CHAT_ID>},"text":"/ajuda"}}'

# one run of the cron
curl http://localhost:8787/cdn-cgi/local/scheduled
```

The tests run inside the Workers runtime with a local D1 and need no secrets:

```sh
npm test
npm run typecheck
npm run format:check
```

## Documentation

These guides are in Portuguese:

- [docs/COMPORTAMENTO.md](docs/COMPORTAMENTO.md): every interval, alert and safety check
- [docs/OPERACAO.md](docs/OPERACAO.md): secrets, deploy, rollback, backup and the outside monitor
- [docs/MODULO-DE-LOJA.md](docs/MODULO-DE-LOJA.md): how to add a store platform

To report a security problem, see [SECURITY.md](SECURITY.md).

Planned: watching the same product in several stores and saying which one is cheapest.

Licensed under [MIT](LICENSE).
