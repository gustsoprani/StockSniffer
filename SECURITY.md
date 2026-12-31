# Security

English | [Português](#segurança)

If you find a security problem, please [report it privately on GitHub](https://github.com/gustsoprani/StockSniffer/security/advisories/new) and don't open a public issue.

What matters most here:

- the Telegram webhook (`/telegram/webhook`) accepting a call without the secret, or a message from another chat
- the test routes (`/dev/*`) answering when they are off, or without the token
- a token, secret or chat id in the code, the git history or the public GitHub Actions logs
- a store page that can make the bot run code, leak data or stop

Only the current `main` branch gets fixes. This is a personal project that I run in my spare time, so I can't promise how fast I'll answer.

## Segurança

Se você achar um problema de segurança, [relate em particular pelo GitHub](https://github.com/gustsoprani/StockSniffer/security/advisories/new) e não abra uma issue pública.

O que mais importa aqui:

- o webhook do Telegram (`/telegram/webhook`) aceitando uma chamada sem o segredo, ou uma mensagem de outro chat
- as rotas de teste (`/dev/*`) respondendo desligadas ou sem o token
- token, segredo ou id do chat no código, no histórico do Git ou nos logs públicos do GitHub Actions
- uma página de loja que faça o robô rodar código, vazar dados ou parar

Só a `main` atual recebe correção. É um projeto pessoal, que toco no tempo livre, então não prometo prazo de resposta.
