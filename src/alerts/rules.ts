/**
 * Regras de alerta de uma fonte (seção 7.2 do PROJETO.md). Função pura: recebe
 * o estado anterior, o atual e o que o banco sabe, e diz o que avisar.
 *
 * Há dois jeitos de não repetir alerta:
 * - de condição (preço-alvo, estoque baixo): ficam ativos na tabela `alerts`
 *   enquanto a condição vale, e só saem de novo depois que ela deixa de valer;
 * - de mudança (reposição, queda de preço, promoção): comparam com a checagem
 *   anterior ou com o histórico, então só valem uma vez por natureza.
 */
import { LOW_STOCK_ALERT_THRESHOLD, PRICE_DROP_MIN_PERCENT, SIZE_MISSING_ALERT_MS } from '../config';
import type { AlertChanges } from '../db/alerts';
import type { PriceHistory } from '../db/snapshots';
import type { AlertType, SourceState } from '../db/types';
import { joinSizeLabels } from '../lib/size-label';

export interface ReferencePrice {
	kind: 'pix' | 'card';
	cents: number;
}

/** O Pix quando a loja mostra; senão, o preço do cartão. */
export function referencePrice(state: Pick<SourceState, 'priceCents' | 'pixPriceCents'>): ReferencePrice {
	return state.pixPriceCents !== null ? { kind: 'pix', cents: state.pixPriceCents } : { kind: 'card', cents: state.priceCents };
}

export type SourceTrigger =
	/** `sizes`: na fonte com vários tamanhos, os que voltaram. */
	| { type: 'restock'; sizes?: string[] }
	| { type: 'low_stock'; stock: number }
	| { type: 'target_price'; targetCents: number; price: ReferencePrice }
	| { type: 'price_drop'; kind: ReferencePrice['kind']; fromCents: number; toCents: number; lowestEver: boolean }
	| { type: 'promo'; listPriceCents: number; previousListPriceCents: number | null }
	/** `labels`: os meus tamanhos que sumiram; `onPage`: os que a página mostra agora, para os botões. */
	| { type: 'size_missing'; labels: string[]; since: number; onPage: string[] }
	/** A leitura que não batia com a anterior virou a base. `reason`: o que não bateu. */
	| { type: 'new_baseline'; reason: string };

/** Os meus tamanhos que não aparecem na página e desde quando. Sem `missing`, todos aparecem. */
export interface MissingSizes {
	missing: readonly string[];
	/** Primeira checagem ok sem eles. */
	since: number;
	/** Os rótulos da página que a fonte ainda não vigia, na ordem dela. */
	onPage: readonly string[];
}

export interface SourceAlertInput {
	/** Estado gravado na fonte antes desta checagem; null se ela nunca deu ok. */
	previous: SourceState | null;
	current: SourceState;
	targetPriceCents: number | null;
	/** Histórico de snapshots, sem a checagem atual. */
	history: PriceHistory;
	/** Alertas desta fonte ativos no banco. */
	active: ReadonlySet<AlertType>;
	/** Fonte com vários tamanhos: os que estavam disponíveis na checagem anterior (do último snapshot). */
	previousAvailableSizes?: readonly string[] | null;
	/** Tamanhos fora da página. Sem o campo, a regra de tamanho sumido não roda. */
	sizes?: MissingSizes;
	now?: number;
	/**
	 * A leitura virou a base depois de SUSPECT_ACCEPT_AT leituras que não
	 * batiam com a anterior, com o motivo. Vem com `previous` nulo: vale como a
	 * primeira checagem.
	 */
	newBaseline?: string;
}

export interface SourceAlertPlan extends AlertChanges {
	/** O que vai na mensagem, na ordem das linhas. Vazio: nada a mandar. */
	notify: SourceTrigger[];
}

/** O que muda a decisão de comprar vem primeiro. A leitura nova vem antes de tudo, porque explica o resto. */
const TRIGGER_ORDER: Record<SourceTrigger['type'], number> = {
	new_baseline: 0,
	restock: 1,
	low_stock: 2,
	target_price: 3,
	price_drop: 4,
	promo: 5,
	size_missing: 6,
};

export function planSourceAlerts({
	previous,
	current,
	targetPriceCents,
	history,
	active,
	previousAvailableSizes,
	sizes,
	now,
	newBaseline,
}: SourceAlertInput): SourceAlertPlan {
	const plan: SourceAlertPlan = { notify: [], open: [], clear: [] };
	if (newBaseline !== undefined) plan.notify.push({ type: 'new_baseline', reason: newBaseline });
	// Na primeira checagem só se grava a linha de base. A exceção é o preço-alvo.
	const firstCheck = previous === null;
	const price = referencePrice(current);

	const onTarget = current.available && targetPriceCents !== null && price.cents <= targetPriceCents;
	if (onTarget && !active.has('target_price')) {
		plan.notify.push({ type: 'target_price', targetCents: targetPriceCents, price });
		plan.open.push({ type: 'target_price', value: String(price.cents) });
	} else if (!onTarget && active.has('target_price')) {
		plan.clear.push('target_price');
	}

	const stock = current.stock;
	const lowStock = current.available && stock !== null && stock <= LOW_STOCK_ALERT_THRESHOLD;
	if (lowStock && !active.has('low_stock')) {
		if (!firstCheck) plan.notify.push({ type: 'low_stock', stock });
		plan.open.push({ type: 'low_stock', value: String(stock) });
	} else if (!lowStock && active.has('low_stock')) {
		plan.clear.push('low_stock');
	}

	// Com o meu tamanho esgotado não sai alerta de preço; a mensagem de reposição já traz os preços.
	if (!firstCheck && current.available) {
		// Outro dos meus tamanhos voltou: é reposição, e a mudança de preço vem dele, não de uma queda.
		const returned = current.availableSizes?.filter((label) => !(previousAvailableSizes ?? []).includes(label)) ?? [];
		if (!previous.available) {
			plan.notify.push(current.availableSizes ? { type: 'restock', sizes: current.availableSizes } : { type: 'restock' });
		} else if (previousAvailableSizes && returned.length > 0) {
			plan.notify.push({ type: 'restock', sizes: returned });
		} else {
			const before = referencePrice(previous);
			// Pix com Pix, cartão com cartão: numa loja Uoou o Pix some quando o produto esgota inteiro.
			// Conta em inteiros: com 0,97 em ponto flutuante, 28500 * 0,97 dá 27644,999...
			if (before.kind === price.kind && (before.cents - price.cents) * 100 >= before.cents * PRICE_DROP_MIN_PERCENT) {
				const lowest = price.kind === 'pix' ? history.lowestPixCents : history.lowestCardCents;
				plan.notify.push({
					type: 'price_drop',
					kind: price.kind,
					fromCents: before.cents,
					toCents: price.cents,
					lowestEver: lowest !== null && price.cents < lowest,
				});
			}
		}
		const listPrice = current.listPriceCents;
		if (listPrice !== null && listPrice !== history.lastListPriceCents) {
			plan.notify.push({ type: 'promo', listPriceCents: listPrice, previousListPriceCents: history.lastListPriceCents });
		}
	}

	// Tamanho fora da página há SIZE_MISSING_ALERT_MS: um aviso só, que encerra em silêncio quando todos voltam.
	// Com a leitura nova virando a base, a troca de grade já foi confirmada, e o aviso sai junto.
	if (sizes && now !== undefined) {
		const missing = sizes.missing.length > 0;
		const due = newBaseline !== undefined || now - sizes.since >= SIZE_MISSING_ALERT_MS;
		if (missing && due && !active.has('size_missing')) {
			plan.notify.push({ type: 'size_missing', labels: [...sizes.missing], since: sizes.since, onPage: [...sizes.onPage] });
			// O botão de troca lê daqui quais tamanhos tirar.
			plan.open.push({ type: 'size_missing', value: joinSizeLabels(sizes.missing) });
		} else if (!missing && active.has('size_missing')) {
			plan.clear.push('size_missing');
		}
	}

	// A fonte voltou a dar ok: encerra o alerta de problema, sem mensagem.
	if (active.has('source_failing')) plan.clear.push('source_failing');
	plan.notify.sort((a, b) => TRIGGER_ORDER[a.type] - TRIGGER_ORDER[b.type]);
	return plan;
}
