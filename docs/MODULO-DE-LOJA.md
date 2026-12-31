# Como criar um módulo de loja

As lojas usam plataformas prontas de e-commerce, e um módulo serve para todas as lojas da mesma plataforma. Loja que usa uma destas quatro já funciona: o `/add` reconhece a página.

| Módulo          | O que lê                                       | Unidades em estoque     | Observações                                                     |
| --------------- | ---------------------------------------------- | ----------------------- | --------------------------------------------------------------- |
| `uoou`          | o HTML da página do produto                    | sim                     | peça sob encomenda conta como disponível                        |
| `nuvemshop`     | o atributo `data-variants` do bloco do produto | sim, se a loja controla | o preço pode mudar por tamanho; troca a foto webp pela original |
| `shopify`       | o JSON público `/products/<handle>.js`         | não                     | reconhece a loja fechada com senha e confere a moeda            |
| `lojaintegrada` | um bloco `acoes-produto` por tamanho           | não                     | uma grade de tamanhos por produto                               |

## O contrato

O módulo é um objeto do tipo `StoreAdapter`, de [`src/stores/types.ts`](../src/stores/types.ts). Quatro campos são obrigatórios:

- `id`: o nome gravado no banco junto da loja. Depois de publicado, não muda mais.
- `isProductPage(html)`: se dá para afirmar que a página é de um produto. Num link que redirecionou, um "não" vira suspeita de loja fechada. Por isso a página de produto sem preço também responde "sim", e o `parse` acusa o que falta.
- `productKey(url)`: o que identifica a peça dentro da loja, tirado do link. Dois links da mesma peça dão a mesma chave. O `pathProductKey`, de [`src/lib/url.ts`](../src/lib/url.ts), resolve quando o caminho do link basta.
- `parse(html)`: lê a página e devolve título, preços, foto e lista de tamanhos.

Os outros são opcionais:

| Campo                                                 | Para quê                                                                     |
| ----------------------------------------------------- | ---------------------------------------------------------------------------- |
| `detect(html)`                                        | reconhecer a plataforma no `/add` de uma loja nova                           |
| `dataUrl(url)`                                        | buscar os dados num endereço menor que a página, como o JSON da Shopify      |
| `priceCurrency(html)`                                 | dizer a moeda, na plataforma que muda o preço conforme o país de quem visita |
| `detectClosed(page)`                                  | reconhecer a loja fechada sem visitar a página inicial                       |
| `photoAlternatives(url)`                              | achar a foto num formato que o Telegram mostra                               |
| `checkIntervalMs`, `soldOutIntervalMs`, `blockWaitMs` | usar prazos diferentes dos normais                                           |

## Regras do parse

- É uma função pura: recebe o corpo da página e devolve o resultado, sem busca e sem relógio. O teste só precisa da fixture.
- Preço em centavos inteiros. O `parseBrl`, de [`src/lib/money.ts`](../src/lib/money.ts), lê "R$ 1.200,00".
- Campo que falta ou vem estranho lança `ParseError(campo, detalhe)`. Na terceira falha seguida, esse texto chega no Telegram. Um preço adivinhado viraria um alerta errado.
- Só o bloco do produto conta. A página também traz o preço de outras peças, e a fixture guarda uma delas para o teste provar que o parser não lê ali.
- Tamanho esgotado entra na lista, com `available: false`. O que não está na lista conta como sumido da página.
- O `variantId` é só daquele tamanho naquela peça. É por ele que o robô percebe que a loja criou a peça de novo.
- Peça sem tamanho, como um boné, usa o rótulo `ONE_SIZE_LABEL`.
- A página vem de fora e pode ter até 5 MB. Expressão regular com repetição sem âncora pode levar um tempo que cresce com o quadrado do tamanho.

## Passo a passo

1. Salve a página de uma peça que você não monitora. A pasta `raw/` fica fora do Git, porque a página completa tem nomes de clientes nas avaliações.

   ```sh
   mkdir -p test/fixtures/raw
   curl -L -A "StockSniffer/1.0 (+https://github.com/gustsoprani/StockSniffer)" -o test/fixtures/raw/pagina.html "<link da peça>"
   ```

2. Escreva o `scripts/reduce-<plataforma>-fixture.mjs`, a partir de um dos quatro que existem. Ele monta uma página pequena só com o que o parser lê, troca o título, a foto e o nome da loja por valores de teste e termina no `sealFixture`. Essa função troca ids, preços, datas, SKU, cores e domínio, e dá erro se ainda sobrar valor que pareça real.

   ```sh
   node scripts/reduce-<plataforma>-fixture.mjs test/fixtures/raw/pagina.html test/fixtures/<plataforma>-produto.html
   ```

   As regras ficam no [`scripts/fixture-rules.mjs`](../scripts/fixture-rules.mjs) e conhecem os formatos das quatro plataformas. Um formato novo de id ou de preço entra lá, e o endereço do CDN da plataforma, no `PLATFORM_HOSTS`. Um nome que sobrar sai com o `scripts/anonymize-fixture.mjs`, que lê um mapa `{ "nome real": "valor de teste" }` guardado também em `raw/`.

3. Faça uma fixture para cada situação: peça disponível, esgotada, em promoção e de tamanho único.

4. Escreva o `src/stores/<plataforma>.ts` e acrescente o módulo ao `ADAPTERS`, em [`src/stores/registry.ts`](../src/stores/registry.ts).

5. Escreva os testes em `test/stores/<plataforma>.spec.ts`: a leitura de cada fixture e um `ParseError` para cada campo que pode faltar. Os casos do `productKey` vão no `registry.spec.ts`.

6. Rode `npm test`, `npm run typecheck` e `npm run format:check`. Depois, com o `npm run dev`, mande o link de uma peça para o bot local, como mostra o [README](../README.pt-BR.md#como-rodar-localmente), e confira a prévia.

## O que um módulo não faz

O robô só vê o que um visitante anônimo vê. Nenhum módulo usa conta, token ou convite de loja, finge ser um navegador ou tenta passar por um desafio anti-robô. Toda busca sai pelo [`src/fetcher.ts`](../src/fetcher.ts), que diz o nome do robô e limita o tempo, o tamanho da resposta e os redirecionamentos.
