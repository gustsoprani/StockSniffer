# StockSniffer

[![CI/CD](https://github.com/gustsoprani/StockSniffer/actions/workflows/ci-cd.yml/badge.svg)](https://github.com/gustsoprani/StockSniffer/actions/workflows/ci-cd.yml)

English | [Português](README.pt-BR.md)

A personal price and stock tracker for clothing stores. It checks product pages on a schedule and sends a Telegram message when my size comes back in stock, when the price drops, or when a store goes on sale. Everything runs on the Cloudflare free plan: one Worker, one Durable Object and a D1 database.

I built it for my own use, for a few Brazilian online shops. The bot messages and most comments in the code are in Portuguese; identifiers are in English.

## What it does

- `/add <link>` in Telegram, or just pasting the link, shows a preview of the product (photo, prices, sizes) and asks which sizes to watch. One store link can watch several sizes, and the bot shows each of them with its own stock. A product sold in a single size, like a cap, skips the size question. If the store is blocking the bot, the reply has a "Try again" button that visits it once per tap.
- `/tamanhos` changes the sizes a product watches and keeps its price history and target price. Pasting the link of a product that is already registered offers the same change, even if the link differs (a variant, a collection path, with or without `www`) or the store renamed the product.
- Each store link is checked about every 30 minutes, even when my size is sold out. Low stock shortens the interval to 10 minutes. Failures back off up to 6 hours. A block puts the whole store on hold, and the scheduler checks none of its links until the wait ends. `/checar` and the panel's check button still visit it, and a reply takes the store off hold. The wait starts at 30 minutes (one hour on Shopify, where some stores answer with an anti-bot page) and doubles with each block in a row, up to 2 hours. A 429 with `Retry-After` waits at least as long as the store asks, up to 6 hours. The bot also checks a store's home page when it suspects the store has closed, and while it stays closed. If that page doesn't look open, the bot also reads one of the store's products, and a product page that opens is enough to treat the store as open. If the home page blocks the bot and the product doesn't open, a closed store goes on hold the same way. For an open store, only the next home page check waits, and its links keep their schedule.
- Alerts: target price reached, price drop of at least 3% from the price in the last alert (small drops add up, the sale price shows up with it, and a price that stays higher for a week becomes the new reference), size back in stock, low stock (with several sizes, the one with the most units has to be low), a store link failing three times in a row (because of the page, the network or an error in the bot itself), and a store closing or reopening. A block sends nothing right away, because blocks come and go during the day. When a store blocks the bot and goes over 12 hours without a single reading, the bot sends one silent message about it.
- If my size stays off the page for two days, usually because the store renamed it, the bot sends one alert with the sizes the page shows now. Tapping one switches the link to that size; "Keep" leaves it as it is.
- A reading that doesn't match the previous one (no size in common, or the same sizes under new variant ids) sends no alert, saves nothing and doesn't count as a failure, since the page did open. On the third in a row, the new reading becomes the baseline and the bot says so, with the size buttons if my size is gone from the new grid. New ids get a second reading two to three minutes later, which is enough if it shows the same ones, because some stores recreate the product when they restock it. A network error or a block between the two readings doesn't discard the first one. A big jump (the price falling by half or doubling, or the whole product selling out while my size was in stock) only counts after a second read, 2 to 3 minutes later, shows the same thing. If the second read shows a different jump, the bot waits for two reads in a row that match, for up to an hour, and then takes the current one.
- If Telegram doesn't take an alert, the check keeps the old state, so the next check sees the same change and tries again. That next check comes early: 2, 4, 8, 16 and 32 minutes later, never past the normal interval, and never before the wait Telegram asks for when it rate-limits the bot. If the reason for the alert is gone before it gets out (the size came back and sold out again), the bot keeps what it was and when, and the daily check reports it.
- A daily self-check at 9:00 (Brasília time) only sends a message when something is wrong: a store link the scheduler stopped checking, a closed store it stopped visiting, an alert still not sent after five tries, stuck because the store closed or blocked the bot, or no longer true by the time it could go out, a store the bot hasn't been able to read for over 12 hours, visits that keep stopping on an error in the bot itself, a page still failing a day after its alert, a link that redirects while the store's home page doesn't answer (so the bot can't tell whether the store closed), or Telegram failing to deliver to the webhook. On Mondays it sends a weekly summary instead, with the week's price and stock changes, each store's last check and any problems. The summary is silent when there are no problems. If the check stops on an error or Telegram doesn't take the message, the bot tries again every hour, and a Monday summary that didn't go out is still sent as a summary on Tuesday. The first summary of each month reminds me to back up the database.
- Stores sometimes answer with a copy of the page from their cache. When the copy is more than an hour old, the product card and the alerts say what time it is from.
- Every 10 minutes the bot pings an outside monitor ([healthchecks.io](https://healthchecks.io)), which e-mails me if the pings stop for an hour. The ping goes out as a failure when two checks in a row find a link nobody is visiting, an alert that won't send, three visits in a row to the same link or store stopped by an error in the bot, a daily check that failed more than once, or that Telegram turned down the bot's last message, so I hear about it even if Telegram is the part that broke. It carries counts only, never a store or product name.
- `/lista` opens a single message that works as a panel: one button per product, with a symbol for its state and the price, eight to a page. Tapping one turns the same message into its card, with buttons to check it, see its history, set the target price, change the sizes, pause it or remove it. The history is a table with one row for each stretch of time without a change.
- Some Shopify stores show prices in the visitor's currency, and the bot visits from the United States. It checks the page's currency during `/add` and before accepting a big price jump, and a price that isn't in reais counts as a failed check. When the page doesn't open or doesn't say the currency, the jump waits up to an hour for one that does. After that it counts, and the alert says the currency wasn't checked. The `/add` preview says so too.
- Other commands: `/status`, `/historico`, `/checar`, `/alvo`, `/pausar`, `/retomar`, `/remover`, `/ajuda`. The bot sends the list in `/ajuda` to Telegram once a day, so the `/` menu shows the same commands.

Planned: watching the same product in several stores, with an alert when one of them is the cheapest. The database already has the tables for it, but `/add` still creates a new product for every link.

## Screenshots

Alerts as they arrive in Telegram, sent with sample data by the `POST /dev/telegram` test route:

<p>
  <img src="docs/images/alert-price.png" alt="Price drop, target price and sale alert" width="36%">
  <img src="docs/images/alert-restock.png" alt="Back in stock alert" width="24%">
  <img src="docs/images/alert-store.png" alt="Failing store link, store closed and store reopened alerts" width="36%">
</p>

## Architecture

```mermaid
flowchart LR
    TG[Telegram] -- webhook --> W[Worker]
    CRON[Cron, every minute<br/>and daily at 9:00] --> W
    W -- RPC --> DO[Checker<br/>Durable Object]
    DO -- fetchPage --> S[Store pages<br/>and JSON]
    DO --> D1[(D1)]
    W --> D1
    DO -- alerts --> TG
    DO -- ping every 10 min --> HC[healthchecks.io]
```

The Worker is thin. It answers `/health`, checks Telegram webhooks (a secret header and my chat id) and forwards the updates and the cron tick to the `Checker` Durable Object. Telegram sends an update again when the reply is slow, which can happen during `/add`, or when the handoff fails, so the checker records each update id in D1 and runs a command only once. On each cron tick, the checker picks up to three store links that are due, fetches them, parses them with the store's module, writes a snapshot and decides which alerts to send.

## Design decisions

**Checks and bot commands run in a Durable Object.** A free Worker invocation gets 10 ms of CPU. The first check in a fresh isolate took about 6 ms in profiling, most of it parsing a 500 KB product page, which leaves little room. A Durable Object call gets 30 s. The Worker passes the cron tick and the Telegram updates along and parses no pages itself. The object is created with `locationHint: 'sam'`, but the hint does not put it in South America: the logs show it running in Chicago (ORD), and the store pages are fetched from there.

**One visit per link at a time.** A Durable Object serves other calls while it waits for a `fetch`, so a tap on the check button could land in the middle of a check the cron had already started, and the same alert would go out twice. The checker keeps the visits in progress in memory, and anyone asking for one that has already started waits for its result.

**One module per store platform.** The shops I follow run on hosted e-commerce platforms, so one module covers every store on the same platform. There are four today:

| Module          | Reads                                                                   | Notes                                             |
| --------------- | ----------------------------------------------------------------------- | ------------------------------------------------- |
| `uoou`          | the product page HTML                                                   | exact stock per size                              |
| `nuvemshop`     | the `data-variants` attribute of the product block in the HTML          | prices can differ per size                        |
| `shopify`       | the public `/products/<handle>.js` JSON, through the optional `dataUrl` | no stock count; detects password-protected stores |
| `lojaintegrada` | one `acoes-produto` block per size in the HTML                          | no stock count; one size grid per product         |

A new store is recognized from its page (`detect`) during `/add` and saved with the module it matched.

**Parsing is a pure function.** Each module turns a page body into a snapshot. The tests feed it reduced copies of real pages (`test/fixtures/`), with names, ids, prices and dates replaced by made-up values. Every request to a store goes through `src/fetcher.ts`, which handles timeouts, redirects, a 5 MB limit on the response body and the user agent. The bot names itself in that user agent (`StockSniffer/1.0` plus a link to this repository) and doesn't pose as a browser. In a test run from Cloudflare, every platform accepted it, and one of them rejected a regular Chrome user agent with a 403.

**No validation library.** Zod was in the first version. Profiling showed it cost about 1.7 ms of CPU per check, a large share of the 10 ms budget, so the parsers and the webhook now read only the fields they use, by hand. A missing or odd field throws a `ParseError` that names it.

**Money in integer cents, dates in UTC milliseconds.** Prices never touch floating point. Dates are stored like `Date.now()` and shown in `America/Sao_Paulo`. Functions that depend on the clock take `now` as a parameter, so tests control time.

**Snapshots only when something changes.** A check writes a snapshot when the price, availability or set of available sizes changes, or once a day. This keeps D1 writes far below the free limit.

## Limits and capacity

| Resource      | Limit                        | Use                                                |
| ------------- | ---------------------------- | -------------------------------------------------- |
| Checks        | 3 per cron run, 1 run/minute | about 4,320 checks a day                           |
| Store links   |                              | about 90 at one check every 30 minutes             |
| D1 reads      | 5 million rows a day         | grows with price history; the first limit to watch |
| D1 writes     | 100,000 rows a day           | low, because of the snapshot rule above            |
| Worker bundle | 64 MiB uncompressed          | about 245 KB, 64 KB compressed                     |

## Running locally

Requirements: Node.js 24 and a Telegram bot token from [@BotFather](https://t.me/BotFather).

```sh
npm ci
cp .dev.vars.example .dev.vars   # fill in the bot token, chat id and secrets
npm run db:migrate:local
npm run dev                      # wrangler dev
npm run dev:cron                 # same, plus a local route to trigger the cron by hand
```

With `DEV_ROUTES=1`, as in the example file, every message starts with `[teste]`, because the local bot may share a chat with the production one.

Tests run inside the Workers runtime with a local D1, through `@cloudflare/vitest-plugin`. They need no secrets.

```sh
npm test
npm run typecheck
npm run format:check
```

## Monitor and backup

Both are optional and only make sense in production.

For the outside monitor, create a check on healthchecks.io with a 10 minute period and a 1 hour grace time, then store its ping URL as a secret with `npx wrangler secret put HEALTHCHECK_URL`. Without the secret, the bot pings nothing.

`npm run db:backup` exports the production D1 to `local/`, which Git ignores, then restores the file into an empty local database and prints how many rows came back. D1's own Time Travel only goes back 7 days on the free plan.

## CI/CD

[`.github/workflows/ci-cd.yml`](.github/workflows/ci-cd.yml) runs on every pull request and on every push to `main`: typecheck, Prettier, tests, and a `wrangler deploy --dry-run` that catches build errors and prints the bundle size. The 64 MiB limit itself is only enforced by Cloudflare on the real deploy.

A push to `main` also deploys, in the `production` environment, which holds the Cloudflare secrets and only accepts `main`. Before deploying, it lists the migrations already applied to the remote D1 and runs [`scripts/check-migrations.mjs`](scripts/check-migrations.mjs). A pending migration with `DROP`, `DELETE`, `TRUNCATE`, `RENAME`, `UPDATE` or `REPLACE` stops the deploy; those are applied by hand. For safe ones, the job prints a D1 Time Travel bookmark first, then applies the migrations, then deploys the Worker, tagged with the commit.

## Adding a store module

1. Save the page of a product you don't track (or the store's product JSON) to `test/fixtures/raw/`, which Git ignores.
2. Reduce it to a small fixture with only what the parser reads, and replace names, ids, prices and dates (see `scripts/reduce-*-fixture.mjs` and `scripts/fixture-rules.mjs`). A test fails if a fixture still has a value that looks real.
3. Write `src/stores/<platform>.ts` implementing `StoreAdapter` from [`src/stores/types.ts`](src/stores/types.ts): `isProductPage`, `productKey`, `parse`, and optionally `detect`, `dataUrl`, `priceCurrency`, `detectClosed`, `soldOutIntervalMs`, `checkIntervalMs` and `blockWaitMs`.
4. Add it to `ADAPTERS` in [`src/stores/registry.ts`](src/stores/registry.ts) and write the tests in `test/stores/`.

The bot only sees what an anonymous visitor sees. Modules never use store accounts, tokens or invite links.

## License

[MIT](LICENSE)
