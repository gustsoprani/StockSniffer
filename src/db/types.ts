/**
 * Tipos de domínio do banco. As linhas do D1 vêm em snake_case, com 0/1 para
 * booleanos; os mapeadores de cada arquivo convertem para estes tipos.
 * Datas são milissegundos desde a época Unix (UTC) e dinheiro é centavos.
 */

import type { SizeState } from '../stores/types';

export type { SizeState };

/** Resultado de uma checagem. */
export const OUTCOMES = [
	'ok',
	'store_closed',
	'product_removed',
	'blocked',
	'module_broken',
	'unknown_page',
	'network_error',
	// Os dois de baixo não vêm do `classify`.
	// A página foi lida, mas não bate com a leitura anterior.
	'suspect',
	// A visita parou num erro do próprio robô (bug), e não da loja.
	'robot_error',
] as const;
export type Outcome = (typeof OUTCOMES)[number];

export const ALERT_TYPES = [
	'target_price',
	'price_drop',
	'restock',
	'low_stock',
	'cheapest_source',
	'source_failing',
	'store_closed',
	'store_reopened',
	'size_missing',
	'new_baseline',
	// Um por episódio, e só depois de STORE_UNREAD_ALERT_MS sem nenhuma leitura. O bloqueio curto não avisa.
	'store_blocked',
] as const;
export type AlertType = (typeof ALERT_TYPES)[number];

export type AlertSubjectType = 'source' | 'product' | 'store';
export type StoreStatus = 'open' | 'closed';

export interface Product {
	id: number;
	name: string;
	desiredSize: string;
	targetPriceCents: number | null;
	active: boolean;
	createdAt: number;
}

export interface Store {
	id: number;
	domain: string;
	adapterId: string;
	name: string;
	status: StoreStatus;
	statusSince: number;
	closedUrl: string | null;
	homeFinalUrl: string | null;
	homeTitle: string | null;
	homeLinkCount: number | null;
	homeCheckedAt: number | null;
	nextCheckAt: number | null;
	lastCheckedAt: number | null;
	/** Tentativas seguidas bloqueadas, em qualquer fonte da loja. Zera na primeira resposta que não seja bloqueio. */
	blockStreak: number;
	/** Até quando nenhuma fonte da loja é checada; nulo sem bloqueio. */
	blockedUntil: number | null;
	/** Última resposta da loja que não foi bloqueio nem erro de rede; nula antes da primeira. */
	lastReadAt: number | null;
	/** Visitas seguidas à loja que pararam num erro do robô. Zera na primeira que termina. */
	errorStreak: number;
	createdAt: number;
}

/** Como a home estava na última vez que pareceu aberta (colunas home_* de stores). */
export interface HomeReference {
	finalUrl: string;
	title: string | null;
	linkCount: number;
}

/** Detalhes gravados em sources.last_error (JSON). */
export interface LastError {
	message: string;
	status?: number;
	finalUrl?: string;
	title?: string;
}

/** A foto da peça a gravar na fonte. */
export interface PagePhoto {
	/** A que vai para o cartão e para os alertas. */
	url: string;
	/** A que a página citou. Nula quando não há outro formato para procurar, ou quando a busca não teve resposta e precisa se repetir. */
	pageUrl: string | null;
}

export interface Source {
	id: number;
	productId: number;
	storeId: number;
	url: string;
	sizeLabel: string;
	active: boolean;
	nextCheckAt: number;
	lastCheckedAt: number | null;
	failCount: number;
	lastOutcome: Outcome | null;
	lastError: LastError | null;
	priceCents: number | null;
	pixPriceCents: number | null;
	listPriceCents: number | null;
	available: boolean | null;
	stock: number | null;
	/** Foto da peça na última checagem ok que trouxe uma. */
	imageUrl: string | null;
	/** A foto que a página citou, quando a `imageUrl` é a mesma em outro formato (`check/photo.ts`). */
	imagePageUrl: string | null;
	/** A hora da página na última checagem ok, quando a loja entregou uma cópia antiga; nula na página nova. */
	pageAt: number | null;
	/** Checagens seguidas em que o alerta não saiu. Zera quando um envio dá certo. */
	notifyAttempts: number;
	/** O aviso que não saiu e espera a próxima checagem; nulo quando o último envio deu certo. */
	pendingAlert: HeldAlert | null;
	/** O aviso que não saiu a tempo, até a conferência diária contar. */
	lostAlert: HeldAlert | null;
	/** Desde quando algum dos meus tamanhos não aparece na página; nulo quando todos aparecem. */
	sizeMissingSince: number | null;
	/** Leituras seguidas que não bateram com a anterior. Zera numa leitura que bate ou quando a nova vira a base. */
	suspectCount: number;
	/** Os ids que a última leitura suspeita mostrou, quando eram ids novos; a seguinte já vale se mostrar os mesmos. */
	suspectVariantIds: string | null;
	/** Quando uma leitura com salto de preço ou de estoque ficou esperando a segunda; nulo sem nenhuma. */
	jumpSeenAt: number | null;
	/** O que essa leitura mostrou (`jumpValue`); a seguinte só confirma o salto se mostrar o mesmo. */
	jumpSeenValue: string | null;
	/** Âncora da queda de preço (`PriceAnchor`), no Pix; nula antes da primeira checagem. */
	anchorPixCents: number | null;
	/** A mesma âncora, no cartão. */
	anchorCardCents: number | null;
	/** Fonte com mais de um tamanho: cada um, da última checagem ok. Nulo com um tamanho só ou antes da primeira checagem. */
	mySizes: SizeReading[] | null;
	createdAt: number;
}

/** Um aviso que o Telegram não aceitou: os tipos que iam na mensagem e a hora da primeira falha. */
export interface HeldAlert {
	types: AlertType[];
	since: number;
}

/** Um dos meus tamanhos numa leitura. Tamanho que não aparece na página conta como esgotado. */
export interface SizeReading {
	label: string;
	available: boolean;
	stock: number | null;
}

/**
 * Âncora da queda de preço, o "Preço de referência" do /status: os preços da
 * última mensagem de preço e estoque ou, se o preço passou 7 dias acima deles,
 * o menor desses dias. Sem mensagem ainda, os da primeira leitura. A
 * queda compara com ela, sempre Pix com Pix e cartão com cartão.
 */
export interface PriceAnchor {
	pixCents: number | null;
	cardCents: number | null;
}

/** O que uma checagem ok diz da fonte: preços e a situação do meu tamanho. */
export interface SourceState {
	priceCents: number;
	pixPriceCents: number | null;
	listPriceCents: number | null;
	available: boolean;
	/** Com mais de um tamanho, o maior estoque entre os que dá para comprar. */
	stock: number | null;
	/** Só na fonte com mais de um tamanho: quais deles dá para comprar. Não vai para o banco. */
	availableSizes?: string[];
	/** Só na fonte com mais de um tamanho: cada um deles, na ordem escolhida. Vai para `sources.my_sizes_json`. */
	sizes?: SizeReading[];
}

export interface Snapshot {
	id: number;
	sourceId: number;
	checkedAt: number;
	priceCents: number;
	pixPriceCents: number | null;
	listPriceCents: number | null;
	available: boolean;
	stock: number | null;
	sizes: SizeState[];
}

export interface Alert {
	id: number;
	subjectType: AlertSubjectType;
	subjectId: number;
	type: AlertType;
	value: string | null;
	sentAt: number;
	clearedAt: number | null;
}

/**
 * Um valor que este código não conhece vale como ausente, com um erro no log. Ele
 * aparece quando o robô volta para uma versão anterior à que criou o valor:
 * lançar erro aqui pararia todas as checagens por causa de uma linha.
 */
function parseKnown<T extends string>(column: string, known: readonly T[], value: string): T | null {
	if ((known as readonly string[]).includes(value)) return value as T;
	console.error({ message: 'valor desconhecido no banco', column, value });
	return null;
}

export function parseOutcome(value: string | null): Outcome | null {
	return value === null ? null : parseKnown('sources.last_outcome', OUTCOMES, value);
}

export function parseAlertType(value: string): AlertType | null {
	return parseKnown('alerts.type', ALERT_TYPES, value);
}
