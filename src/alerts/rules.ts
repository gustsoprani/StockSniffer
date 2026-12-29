/**
 * Regras de alerta de uma fonte (seção 7.2 do PROJETO.md). Função pura: recebe
 * o estado anterior, o atual e o que o banco sabe, e diz o que avisar.
 *
 * Há dois jeitos de não repetir alerta:
 * - de condição (preço-alvo, estoque baixo): ficam ativos na tabela `alerts`
 *   enquanto a condição vale, e só saem de novo depois que ela deixa de valer;
 * - de mudança (reposição, queda de preço): comparam com a checagem anterior
 *   ou com a âncora, então só valem uma vez por natureza.
 *
 * A queda de preço compara com a âncora (`PriceAnchor`): os preços da última
 * mensagem que saiu. Assim a queda que vem aos poucos soma, e uma subida curta
 * não muda a conta. Preço que passa PRICE_ANCHOR_WINDOW_MS acima dela vira a
 * âncora nova, para uma promoção antiga não calar as seguintes.
 */
import { LOW_STOCK_ALERT_THRESHOLD, PRICE_DROP_MIN_PERCENT, SIZE_MISSING_ALERT_MS } from '../config';
import type { AlertChanges } from '../db/alerts';
import type { PriceHistory } from '../db/snapshots';
import type { AlertType, HeldAlert, PriceAnchor, Source, SourceState } from '../db/types';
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
	/** `perSize`: há mais de um dos meus tamanhos à venda, e `stock` é o do que tem mais. */
	| { type: 'low_stock'; stock: number; perSize?: true }
	| { type: 'target_price'; targetCents: number; price: ReferencePrice }
	/** `fromCents`: a âncora. `promo`: o "De" e o preço do cartão, quando o "De" é maior. */
	| {
			type: 'price_drop';
			kind: ReferencePrice['kind'];
			fromCents: number;
			toCents: number;
			lowestEver: boolean;
			promo?: { listPriceCents: number; priceCents: number };
	  }
	/** `labels`: os meus tamanhos que sumiram; `onPage`: os que a página mostra agora, para os botões. */
	| { type: 'size_missing'; labels: string[]; since: number; onPage: string[] }
	/** A leitura que não batia com a anterior virou a base. */
	| ({ type: 'new_baseline' } & NewBaseline);

export interface NewBaseline {
	/** `new_ids`: os mesmos tamanhos com outros ids. `other_grid`: nenhum tamanho em comum. */
	kind: 'new_ids' | 'other_grid';
	/** O que não bateu, por extenso. */
	reason: string;
}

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
	/** Âncora gravada na fonte. Sem o campo (ou com um lado nulo), vale o preço da checagem anterior. */
	anchor?: PriceAnchor;
	/** Alertas desta fonte ativos no banco. */
	active: ReadonlySet<AlertType>;
	/** Fonte com vários tamanhos: os que estavam disponíveis na checagem anterior (do último snapshot). */
	previousAvailableSizes?: readonly string[] | null;
	/** Tamanhos fora da página. Sem o campo, a regra de tamanho sumido não roda. */
	sizes?: MissingSizes;
	now?: number;
	/**
	 * A leitura virou a base depois de repetir que não bate com a anterior. O
	 * meu tamanho ainda se compara com o de antes, mas o preço não: a peça da
	 * página pode ser outra.
	 */
	newBaseline?: NewBaseline;
}

export interface SourceAlertPlan extends AlertChanges {
	/** O que vai na mensagem, na ordem das linhas. Vazio: nada a mandar. */
	notify: SourceTrigger[];
	/** Âncora a gravar, contando que a mensagem saiu. Se ela não sair, nada é gravado. */
	anchor: PriceAnchor;
}

/**
 * A âncora que vale nesta checagem: a gravada ou, sem ela, o preço da checagem
 * anterior (fontes de antes da v2.8 e Pix que apareceu agora). Sem checagem
 * anterior, nula: não há com o que comparar. Se o menor preço dos últimos
 * PRICE_ANCHOR_WINDOW_MS está acima dela, vale esse.
 */
function effectiveAnchor(stored: PriceAnchor | undefined, previous: SourceState | null, history: PriceHistory): PriceAnchor {
	const raise = (anchor: number | null, recent: number | null) => (anchor === null ? null : Math.max(anchor, recent ?? anchor));
	return {
		pixCents: raise(stored?.pixCents ?? previous?.pixPriceCents ?? null, history.recentPixCents),
		cardCents: raise(stored?.cardCents ?? previous?.priceCents ?? null, history.recentCardCents),
	};
}

/**
 * A âncora depois da checagem. Mensagem que saiu leva os preços que mostrou;
 * sem mensagem, fica a que valia, e o lado ainda vazio começa no preço atual.
 * O Pix que sumiu (numa loja Uoou, com a peça toda esgotada) não apaga a âncora dele.
 */
function nextPriceAnchor(anchor: PriceAnchor, current: SourceState, notified: boolean): PriceAnchor {
	if (notified) return { pixCents: current.pixPriceCents ?? anchor.pixCents, cardCents: current.priceCents };
	return { pixCents: anchor.pixCents ?? current.pixPriceCents, cardCents: anchor.cardCents ?? current.priceCents };
}

/** O que muda a decisão de comprar vem primeiro. */
const TRIGGER_ORDER: Record<SourceTrigger['type'], number> = {
	restock: 0,
	low_stock: 1,
	target_price: 2,
	price_drop: 3,
	new_baseline: 4,
	size_missing: 5,
};

export function planSourceAlerts({
	previous,
	current,
	targetPriceCents,
	history,
	anchor: storedAnchor,
	active,
	previousAvailableSizes,
	sizes,
	now,
	newBaseline,
}: SourceAlertInput): SourceAlertPlan {
	const plan: Omit<SourceAlertPlan, 'anchor'> = { notify: [], open: [], clear: [] };
	if (newBaseline) plan.notify.push({ type: 'new_baseline', ...newBaseline });
	// Na primeira checagem só se grava a linha de base. A exceção é o preço-alvo.
	const firstCheck = previous === null;
	const price = referencePrice(current);
	const anchor = effectiveAnchor(storedAnchor, previous, history);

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
		const perSize = (current.availableSizes?.length ?? 0) > 1;
		if (!firstCheck) plan.notify.push({ type: 'low_stock', stock, ...(perSize && { perSize }) });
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
		} else if (!newBaseline) {
			// Pix com Pix, cartão com cartão: numa loja Uoou o Pix some quando o produto esgota inteiro.
			// Conta em inteiros: com 0,97 em ponto flutuante, 28500 * 0,97 dá 27644,999...
			const from = price.kind === 'pix' ? anchor.pixCents : anchor.cardCents;
			if (from !== null && (from - price.cents) * 100 >= from * PRICE_DROP_MIN_PERCENT) {
				const lowest = price.kind === 'pix' ? history.lowestPixCents : history.lowestCardCents;
				const list = current.listPriceCents;
				plan.notify.push({
					type: 'price_drop',
					kind: price.kind,
					fromCents: from,
					toCents: price.cents,
					lowestEver: lowest !== null && price.cents < lowest,
					// O "De" sozinho não avisa: ele só aparece junto de uma queda.
					...(list !== null && list > current.priceCents && { promo: { listPriceCents: list, priceCents: current.priceCents } }),
				});
			}
		}
	}

	// Tamanho fora da página há SIZE_MISSING_ALERT_MS: um aviso só, que encerra em silêncio quando todos voltam.
	// Com a leitura nova virando a base, a troca de grade já foi confirmada, e o aviso sai junto.
	if (sizes && now !== undefined) {
		const missing = sizes.missing.length > 0;
		const due = newBaseline || now - sizes.since >= SIZE_MISSING_ALERT_MS;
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
	return { ...plan, anchor: nextPriceAnchor(anchor, current, plan.notify.length > 0) };
}

/** O aviso que fica pendente depois de um envio que falhou. A hora é a da primeira falha, enquanto o motivo for o mesmo. */
export function pendingAfterFailure(pending: HeldAlert | null, types: AlertType[], now: number): HeldAlert {
	const same = pending?.types.some((type) => types.includes(type));
	return { types, since: same ? pending!.since : now };
}

/**
 * O aviso que se perdeu nesta checagem, somado ao que a conferência diária
 * ainda não contou. `types` é o que esta checagem tem a avisar: o tipo pendente
 * que não está mais ali perdeu o motivo antes de sair. A reposição conta a
 * situação inteira da peça, então com ela nada se perde.
 */
export function lostAlertAfter(
	{ pendingAlert, lostAlert }: Pick<Source, 'pendingAlert' | 'lostAlert'>,
	types: readonly AlertType[],
): HeldAlert | undefined {
	if (!pendingAlert || types.includes('restock')) return undefined;
	const gone = pendingAlert.types.filter((type) => !types.includes(type));
	if (gone.length === 0) return undefined;
	return {
		types: [...new Set([...(lostAlert?.types ?? []), ...gone])],
		since: Math.min(lostAlert?.since ?? pendingAlert.since, pendingAlert.since),
	};
}
