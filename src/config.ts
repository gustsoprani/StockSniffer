/** Valores ajustáveis do monitor, num lugar só. */

/** Tempo máximo de uma busca, contando os redirecionamentos e o download do HTML. */
export const FETCH_TIMEOUT_MS = 15_000;

/**
 * Tamanho máximo do corpo de uma resposta, já descomprimido. A maior página de
 * peça vista até hoje tem menos de 1 MB. Sem limite, um link errado no /add (um
 * vídeo, um arquivo) encheria a memória do Worker, que é de 128 MB.
 */
export const MAX_BODY_BYTES = 5 * 1024 * 1024;

/** A foto que o Telegram baixa por um link tem até 5 MB. */
export const PHOTO_MAX_BYTES = 5 * 1024 * 1024;

/** Tempo máximo da pergunta se uma foto existe. Curto: ela vem antes do alerta, que sai com a foto da página se não houver resposta. */
export const PHOTO_TIMEOUT_MS = 5_000;

/** Redirecionamentos seguidos por busca. Cada salto é um fetch e conta no limite de 50 por execução do Worker. */
export const MAX_REDIRECTS = 5;

/**
 * O robô se identifica, com o link do repositório, em vez de fingir ser um
 * navegador. O fetch do Worker não manda User-Agent nenhum, e algumas lojas
 * recusam requisição sem ele. Num teste saindo da Cloudflare, as quatro plataformas aceitaram este User-Agent, e a Loja
 * Integrada recusou (403) o de um Chrome comum, que o robô usava até então.
 */
export const USER_AGENT = 'StockSniffer/1.0 (+https://github.com/gustsoprani/StockSniffer)';

/**
 * Página que saiu do cache da loja com mais do que isto é antiga: o cartão e os
 * alertas dizem a hora dela, porque o preço e o estoque podem já ter mudado.
 */
export const STALE_PAGE_MS = 60 * 60 * 1000;

/** Sem nenhuma mudança, a fonte ganha um snapshot quando o último tem esta idade, para o histórico ter um ponto por dia. */
export const SNAPSHOT_MAX_AGE_MS = 24 * 60 * 60 * 1000;

const MINUTE = 60 * 1000;

/**
 * Visitas por execução do Cron (uma por minuto), nunca duas na mesma loja. A de
 * uma fonte gasta até 8 buscas externas: a página, 5 redirecionamentos e o alerta,
 * que pode ir com foto e, se a foto falhar, de novo só com o texto. Na Shopify, um
 * salto de preço lê também o HTML da peça, com até 6 buscas a mais. Na
 * Nuvemshop, uma foto nova soma até 2. A da home gasta até 13, porque pode ler
 * também uma peça, mais um alerta para cada outro link com problema. O sinal de
 * vida soma uma, e a loja que bloqueia o robô há horas, um aviso. O limite é de
 * 50 por chamada.
 */
export const SOURCES_PER_RUN = 3;

/** Fontes vencidas lidas por execução, para sobrar candidata quando várias são da mesma loja. */
export const DUE_CANDIDATES_LIMIT = 50;

/**
 * Antes da busca, a fonte escolhida é adiada por este tempo. Assim duas
 * execuções não pegam a mesma fonte, e uma execução que caia no meio devolve a
 * fonte à fila depois desse prazo.
 */
export const RESERVATION_MS = 5 * MINUTE;

// Intervalos até a próxima checagem, usados no `next-check.ts`.

export const CHECK_INTERVAL_MS = 30 * MINUTE;

/** Meu tamanho com estoque até LOW_STOCK_THRESHOLD: olhar mais vezes. */
export const LOW_STOCK_INTERVAL_MS = 10 * MINUTE;
export const LOW_STOCK_THRESHOLD = 3;

/**
 * Meu tamanho esgotado: esperando reposição, que é o alerta mais importante e
 * pode durar pouco. Um módulo de loja pode usar outro valor (`soldOutIntervalMs`).
 */
export const SOLD_OUT_INTERVAL_MS = 30 * MINUTE;

/**
 * Shopify, com o meu tamanho disponível ou esgotado. Era 1 h, porque algumas
 * lojas Shopify respondem 429 com página anti-robô. O bloqueio parece vir da
 * saída compartilhada dos Workers, e não do ritmo das visitas. Se, com 30 min,
 * mais de 20% das visitas voltarem bloqueadas, o certo é voltar para 1 h.
 */
export const SHOPIFY_CHECK_INTERVAL_MS = 30 * MINUTE;
export const SHOPIFY_SOLD_OUT_INTERVAL_MS = 30 * MINUTE;

/** Primeira espera de uma loja Shopify que bloqueou o robô. Separada do intervalo, para a visita mais frequente não virar insistência. */
export const SHOPIFY_BLOCK_WAIT_MS = 60 * MINUTE;

/** Espera depois da primeira falha; dobra a cada falha seguida, até FAILURE_BACKOFF_MAX_MS. */
export const FAILURE_BACKOFF_START_MS = 15 * MINUTE;
export const FAILURE_BACKOFF_MAX_MS = 6 * 60 * MINUTE;

/**
 * Teto da espera de uma loja que bloqueou o robô. A espera começa em 30 min, ou
 * no `blockWaitMs` do módulo, e dobra até aqui. Esperar mais não ajudou: na
 * semana em que a Shopify mais bloqueou (uns 60% das visitas, em dezembro de
 * 2026), o bloqueio vinha também depois de 5 a 6 h parada, e a espera longa só
 * tirava chances de leitura. Na semana seguinte, já com este teto, foram 16%, e
 * não dá para saber se foi por causa dele. Um `Retry-After` maior ainda vale,
 * até FAILURE_BACKOFF_MAX_MS.
 */
export const STORE_BLOCK_MAX_MS = 120 * MINUTE;

/** Teto da espera de produto removido: algumas lojas tiram a página do ar ao esgotar e publicam de novo na reposição. */
export const REMOVED_BACKOFF_MAX_MS = 120 * MINUTE;

/**
 * Loja fechada: intervalo entre as checagens da home. Também vale para a fonte
 * com suspeita de loja fechada e para a home que não deu para avaliar.
 */
export const CLOSED_STORE_INTERVAL_MS = 15 * MINUTE;

// Checagem da home. A home de uma loja pequena tem uns 40 links internos distintos.

/** Sem referência guardada, a home aberta precisa de pelo menos estes links internos distintos. */
export const HOME_MIN_LINKS = 15;

/** Com referência, a loja é dada como fechada se os links internos caem abaixo desta fração da referência. */
export const HOME_LINK_DROP_RATIO = 0.3;

/** Se o título da home mudou, basta cair abaixo desta fração da referência. */
export const HOME_TITLE_CHANGED_LINK_RATIO = 0.7;

// Alertas.

/** Queda mínima do preço, em % da âncora (`PriceAnchor`), para sair o alerta de queda. Inteiro, para a conta ser exata. */
export const PRICE_DROP_MIN_PERCENT = 3;

/**
 * Preço que fica acima da âncora por este tempo vira a âncora nova: o
 * menor dele no período. Sem isso, uma promoção de semanas atrás deixava as
 * quedas seguintes sem aviso. Um pico mais curto não conta, para a mesma
 * promoção indo e voltando não avisar toda vez.
 */
export const PRICE_ANCHOR_WINDOW_MS = 7 * 24 * 60 * MINUTE;

/** Meu tamanho com até estas unidades gera o alerta de estoque baixo. Com vários tamanhos, vale o que tem mais. */
export const LOW_STOCK_ALERT_THRESHOLD = 2;

/** Falhas seguidas na mesma fonte até o alerta de fonte com problema. */
export const SOURCE_FAILING_ALERT_AT = 3;

/**
 * Falha de página ainda sem solução tanto tempo depois do alerta volta a
 * aparecer na conferência diária, todo dia: o alerta sai uma vez só.
 */
export const SOURCE_FAILING_REMIND_MS = 24 * 60 * MINUTE;

/** Erros seguidos do próprio robô, na mesma fonte ou na mesma loja, até o vigia externo receber falha. */
export const ROBOT_ERROR_ALERT_AT = 3;

/**
 * Tempo com um dos meus tamanhos fora da página até o aviso de tamanho sumido.
 * Os quatro módulos leem os tamanhos esgotados também, então sumir quer dizer
 * que a loja trocou o nome do tamanho ou tirou ele da grade. Dois dias dão
 * folga para uma página que a loja está editando.
 */
export const SIZE_MISSING_ALERT_MS = 2 * 24 * 60 * MINUTE;

// Checagem suspeita: a leitura não bate com a anterior.

/**
 * Leituras seguidas que não batem com a anterior até a nova virar a base, com
 * um aviso. Antes disso, elas não geram alerta nem gravam estado, e também não
 * contam como falha, porque a página abriu. Para nenhum tamanho em comum, ler de
 * novo logo não adianta: um módulo que lê errado erra igual. Os mesmos tamanhos
 * com outros ids não esperam tanto porque é assim que aparece a reposição da loja
 * que recadastra a peça, então a segunda leitura vem em JUMP_RECHECK_MS e, igual
 * à primeira, já vale.
 */
export const SUSPECT_ACCEPT_AT = 3;

/**
 * Salto do preço de referência que só vale depois de uma segunda leitura, em %
 * do preço anterior. Inteiros, para a conta ser exata. Um preço lido errado e
 * gravado viraria alerta falso de queda, na hora ou quando a leitura certa voltasse.
 */
export const PRICE_JUMP_DROP_PERCENT = 50;
export const PRICE_JUMP_RISE_PERCENT = 100;

/** Espera até a segunda leitura de um salto de valor ou de ids novos. Com a variação de ±15%, fica entre 2,1 e 2,9 min. */
export const JUMP_RECHECK_MS = 2.5 * MINUTE;

/**
 * Tempo, desde o primeiro salto, para duas leituras seguidas mostrarem o mesmo.
 * Depois dele, vale a leitura do momento, mesmo sem a moeda conferida.
 */
export const JUMP_CONFIRM_MAX_MS = 60 * MINUTE;

// Saúde do robô e resumo semanal.

/**
 * Cron da tarefa diária: 12:00 UTC, 9h em Brasília (o Brasil não tem horário de
 * verão desde 2019). Tem que ser igual ao segundo cron do wrangler.jsonc.
 */
export const DAILY_CRON = '0 12 * * *';

/** Dia do resumo semanal, no horário de Brasília: 0 é domingo, 1 é segunda. */
export const WEEKLY_SUMMARY_WEEKDAY = 1;

/** Fonte vencida há mais que isto conta como parada: o agendador já devia ter pegado ela. */
export const HEALTH_OVERDUE_MS = 60 * MINUTE;

/**
 * Fonte sem checagem há mais que isto conta como parada, mesmo com a próxima
 * marcada para o futuro. A maior espera normal fica perto de 7 h (6 h de falha
 * mais a variação de 15%).
 */
export const HEALTH_STALE_MS = 12 * 60 * MINUTE;

/**
 * Loja sem leitura há mais que isto entra na conferência diária, todo dia,
 * enquanto o robô não consegue ler ela. Se é por bloqueio, sai também um aviso
 * na hora, sem som, um por episódio. O bloqueio mais curto não avisa: um por
 * bloqueio era a maior parte das mensagens, e nenhum pedia ação.
 */
export const STORE_UNREAD_ALERT_MS = 12 * 60 * MINUTE;

/** Erro de entrega do webhook mais novo que isto entra no aviso. */
export const HEALTH_WEBHOOK_ERROR_WINDOW_MS = 24 * 60 * MINUTE;

/**
 * Sinal de vida: de quantos em quantos minutos o robô chama o vigia externo.
 * Tem que ser igual ao período configurado no vigia, e dividir 60 sem resto.
 */
export const HEARTBEAT_EVERY_MINUTES = 10;
export const HEARTBEAT_TIMEOUT_MS = 10_000;

/**
 * Com o Telegram recusando mensagens, ou com a conferência diária parada num
 * erro, de quanto em quanto tempo o robô tenta de novo o que não tem outra nova
 * tentativa. Um pouco menos de 1 h: a tentativa sai junto do sinal de vida, e o
 * Cron atrasa alguns segundos de um para outro.
 */
export const TELEGRAM_RETRY_MS = 55 * MINUTE;

/** Tempo máximo de um envio ao Telegram. */
export const TELEGRAM_TIMEOUT_MS = 10_000;

/**
 * Alerta que não saiu: a fonte volta em 2 min e a espera dobra a cada tentativa
 * (2, 4, 8, 16 e 32 min), nunca além do intervalo normal dela. Depois de
 * NOTIFY_RETRY_MAX tentativas, fica no intervalo normal e entra na conferência diária.
 */
export const NOTIFY_RETRY_START_MS = 2 * MINUTE;
export const NOTIFY_RETRY_MAX = 5;

/**
 * Por quanto tempo o webhook lembra um update recebido, para ignorar o reenvio
 * do Telegram. O Telegram guarda um update não entregue por no máximo 24 h.
 */
export const TELEGRAM_UPDATE_TTL_MS = 2 * 24 * 60 * MINUTE;

// Bot.

/** Tempo que o bot espera a resposta de uma pergunta (o valor do /alvo, por exemplo). */
export const PENDING_ACTION_TTL_MS = 15 * MINUTE;

/**
 * Produtos por página no painel do /lista. Com o botão de cada um e a
 * navegação, a mensagem cabe na tela do celular sem rolar muito.
 */
export const LIST_PAGE_SIZE = 8;

/** Variação aleatória de todos os intervalos (0,15 = ±15%), para as checagens não andarem em bloco. */
export const INTERVAL_JITTER = 0.15;
