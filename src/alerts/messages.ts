/** Texto dos alertas no HTML do Telegram. Funções puras. */
import { SUSPECT_ACCEPT_AT } from '../config';
import type { LongBlockedStore } from '../db/stores';
import type { LastError, Outcome, Product, SizeReading, Source, SourceState, Store } from '../db/types';
import { formatBrl } from '../lib/money';
import { sizeLabelText } from '../lib/size-label';
import { formatDateTime, formatDuration, formatOrigin } from '../lib/time';
import { keepSizeButton, pauseButton, sizeButton } from '../telegram/callbacks';
import type { InlineButton, TelegramMessage } from '../telegram/client';
import type { NewBaseline, SourceTrigger } from './rules';

/** O HTML do Telegram só exige escapar `&`, `<` e `>`; as aspas entram por causa do `href`. */
const HTML_ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };

export function escapeHtml(text: string): string {
	return text.replace(/[&<>"]/g, (c) => HTML_ESCAPES[c]);
}

export interface SourceContext {
	product: Pick<Product, 'id' | 'name'>;
	store: Pick<Store, 'name'>;
	source: Pick<Source, 'id' | 'url' | 'sizeLabel'>;
}

function triggerLine(trigger: SourceTrigger): string {
	switch (trigger.type) {
		case 'restock':
			return trigger.sizes?.length ? `Voltou ao estoque: ${trigger.sizes.join(', ')}` : 'Voltou ao estoque';
		case 'low_stock':
			if (trigger.perSize) return `Estoque baixo: no máximo ${units(trigger.stock)} de cada tamanho`;
			return trigger.stock <= 1 ? 'Última unidade' : `Últimas ${trigger.stock} unidades`;
		case 'target_price':
			return `Chegou no preço-alvo de ${formatBrl(trigger.targetCents)}`;
		case 'price_drop': {
			const percent = Math.round(((trigger.fromCents - trigger.toCents) / trigger.fromCents) * 100);
			const what = trigger.kind === 'pix' ? 'O preço no Pix' : 'O preço';
			const lowest = trigger.lowestEver ? ', o menor desde o início do monitoramento' : '';
			const drop = `${what} caiu ${percent}% em relação à referência: de ${formatBrl(trigger.fromCents)} para ${formatBrl(trigger.toCents)}${lowest}`;
			if (!trigger.promo) return drop;
			const { listPriceCents, priceCents } = trigger.promo;
			return `${drop}\nEm promoção: de ${formatBrl(listPriceCents)} por ${formatBrl(priceCents)} no cartão`;
		}
		case 'size_missing':
			return sizeMissingLine(trigger);
		case 'new_baseline':
			return newBaselineLine(trigger);
	}
}

function newBaselineLine({ kind, reason }: NewBaseline): string {
	if (kind === 'new_ids') {
		return (
			'Os tamanhos da página têm os mesmos nomes, mas outros ids na loja. Deve ser a loja recadastrando a peça; ' +
			'confira no link se ainda é a mesma. O preço não foi comparado com o de antes.'
		);
	}
	return (
		`Em ${SUSPECT_ACCEPT_AT} checagens seguidas, a leitura da página não bateu com a anterior: ${reason}. ` +
		'A leitura nova passou a valer como base, e o preço não foi comparado com o de antes. ' +
		'Se a loja não trocou a grade, o módulo pode estar lendo a página errado.'
	);
}

function sizeMissingLine({ labels, since, onPage }: Extract<SourceTrigger, { type: 'size_missing' }>): string {
	const one = labels.length === 1;
	const what = one ? `O tamanho ${labels[0]} sumiu` : `Os tamanhos ${labels.join(', ')} sumiram`;
	const state = one ? 'conta como esgotado' : 'contam como esgotados';
	const keep = one ? `para seguir com o ${labels[0]}` : 'para seguir com eles';
	const choice =
		onPage.length > 0
			? `Se a loja trocou o nome, toque no tamanho novo; ${keep}, toque em Manter.`
			: `A página não mostra outro tamanho; ${keep}, toque em Manter.`;
	return `${what} da página em ${formatDateTime(since)} e, desde então, ${state}. ${choice}`;
}

/** Os tamanhos da página, quatro por linha, e o "Manter" embaixo. */
function sizeButtons(sourceId: number, onPage: readonly string[]): InlineButton[][] {
	const buttons = onPage.map((label) => sizeButton(sourceId, label)).filter((b): b is InlineButton => b !== null);
	const rows: InlineButton[][] = [];
	for (let i = 0; i < buttons.length; i += 4) rows.push(buttons.slice(i, i + 4));
	return [...rows, [keepSizeButton(sourceId)]];
}

function units(stock: number): string {
	return stock === 1 ? '1 unidade' : `${stock} unidades`;
}

/** Cada tamanho com a sua situação, como "M 4 unidades · G esgotado". */
export function sizeReadingsText(sizes: readonly SizeReading[]): string {
	return sizes.map((s) => `${s.label} ${!s.available ? 'esgotado' : s.stock === null ? 'disponível' : units(s.stock)}`).join(' · ');
}

/** A página que a loja tirou do cache já era antiga: o preço e o estoque são daquela hora. */
export function stalePageLine(pageAt: number, now: number): string {
	return `A loja entregou uma página ${formatOrigin(pageAt, now)}`;
}

/** O "Pausar" pausa o produto pelo webhook e vira "Retomar" na mesma mensagem. */
function sourceButtons({ product, source }: SourceContext): InlineButton[][] {
	return [[{ text: 'Abrir na loja', url: source.url }, pauseButton(product.id)]];
}

function sourceHeader({ store, source }: SourceContext): string {
	return `${escapeHtml(store.name)} · ${escapeHtml(sizeLabelText(source.sizeLabel))}`;
}

/**
 * Alertas de preço e estoque de uma checagem, numa mensagem só, uma linha por
 * gatilho, na ordem recebida. Com `imageUrl`, a mensagem leva a foto da peça.
 * `currencyUnverified`: o preço pode estar em outra moeda, e a mensagem diz isso.
 * `stalePage`: a leitura é de uma cópia antiga da página, e a mensagem diz de quando.
 */
export function sourceAlertMessage(
	ctx: SourceContext,
	state: SourceState,
	triggers: readonly SourceTrigger[],
	{
		imageUrl,
		currencyUnverified,
		stalePage,
	}: { imageUrl?: string; currencyUnverified?: boolean; stalePage?: { pageAt: number; now: number } } = {},
): TelegramMessage {
	const lines = triggers.map(triggerLine);
	if (currencyUnverified) lines.push('Não consegui conferir a moeda desse preço. Confira na loja antes de comprar.');
	const details = [
		sourceHeader(ctx),
		...(state.pixPriceCents !== null ? [`Pix: ${formatBrl(state.pixPriceCents)}`] : []),
		`Cartão: ${formatBrl(state.priceCents)}`,
		...(state.listPriceCents !== null ? [`De: ${formatBrl(state.listPriceCents)}`] : []),
		// Fonte com vários tamanhos: cada um com o seu estoque.
		...(state.sizes
			? [`Tamanhos: ${escapeHtml(sizeReadingsText(state.sizes))}`]
			: state.stock !== null
				? [`Estoque: ${units(state.stock)}`]
				: []),
		...(stalePage ? [stalePageLine(stalePage.pageAt, stalePage.now)] : []),
	];
	const html = [`<b>${escapeHtml(ctx.product.name)}</b>`, ...lines.map(escapeHtml), '', ...details].join('\n');
	const missing = triggers.find((t): t is Extract<SourceTrigger, { type: 'size_missing' }> => t.type === 'size_missing');
	const buttons = [...sourceButtons(ctx), ...(missing ? sizeButtons(ctx.source.id, missing.onPage) : [])];
	return { html, buttons, ...(imageUrl && { photoUrl: imageUrl }) };
}

/** Falha que conta na fonte. Loja fechada e robô bloqueado são da loja, e a leitura suspeita mostra que a página abre. */
export type SourceFailureOutcome = Exclude<Outcome, 'ok' | 'store_closed' | 'blocked' | 'suspect'>;

function failureDetail(outcome: SourceFailureOutcome, error: LastError): string {
	switch (outcome) {
		case 'module_broken':
			return `O módulo da loja não conseguiu ler a página (${error.message}).`;
		case 'unknown_page': {
			const title = error.title ? `título "${error.title}"` : 'sem título';
			return `A página não parece de produto: HTTP ${error.status ?? '?'}, ${title}, URL final ${error.finalUrl ?? '?'}.`;
		}
		case 'product_removed':
			return `O produto saiu do ar (${error.message}). A fonte continua sendo checada, porque a página pode voltar na reposição.`;
		case 'network_error':
			return `Erro de rede (${error.message}).`;
		case 'robot_error':
			return 'O robô deu erro ao tratar a leitura. O motivo está no log.';
	}
}

/** Fonte com falhas seguidas. O texto depende do último resultado. */
export function sourceFailingMessage(
	ctx: SourceContext,
	failure: { outcome: SourceFailureOutcome; error: LastError; failCount: number },
): TelegramMessage {
	const html = [
		`<b>Fonte com problema: ${escapeHtml(ctx.product.name)}</b>`,
		sourceHeader(ctx),
		escapeHtml(`${failure.failCount} falhas seguidas. ${failureDetail(failure.outcome, failure.error)}`),
	].join('\n');
	return { html, buttons: sourceButtons(ctx) };
}

export function storeClosedMessage(store: Pick<Store, 'name' | 'domain'>, closure: { closedUrl: string; since: number }): TelegramMessage {
	const html = [
		`<b>Loja fechou: ${escapeHtml(store.name)}</b>`,
		`Fechada desde ${formatDateTime(closure.since)}.`,
		`Página de bloqueio: ${escapeHtml(closure.closedUrl)}`,
	].join('\n');
	return { html, buttons: [[{ text: 'Abrir na loja', url: `https://${store.domain}/` }]] };
}

/** Loja que bloqueia o robô há horas. Sem som: não pede pressa, e pode sair de madrugada. */
export function storeBlockedMessage({ name, domain, status, lastReadAt, productCount }: LongBlockedStore): TelegramMessage {
	const products = productCount === 1 ? 'A peça dela está sem vigia.' : `As ${productCount} peças dela estão sem vigia.`;
	const detail = status === 'closed' ? 'Para o robô, ela segue fechada; confira se já reabriu.' : `${products} Confira na loja.`;
	const html = [`<b>Loja bloqueando o robô: ${escapeHtml(name)}</b>`, `Sem leitura desde ${formatDateTime(lastReadAt)}. ${detail}`].join(
		'\n',
	);
	return { html, buttons: [[{ text: 'Abrir na loja', url: `https://${domain}/` }]], silent: true };
}

/** `late`: o aviso não saiu na hora da reabertura, e este é de uma tentativa seguinte. */
export function storeReopenedMessage(
	store: Pick<Store, 'name' | 'domain'>,
	reopening: { closedForMs: number; reopenedAt: number; late?: boolean },
): TelegramMessage {
	const closedFor = `Ficou fechada por ${formatDuration(reopening.closedForMs)}`;
	const html = [
		`<b>Loja reabriu: ${escapeHtml(store.name)}</b>`,
		reopening.late
			? `${closedFor} e reabriu em ${formatDateTime(reopening.reopenedAt)}. O aviso não saiu na hora; as peças dela já voltaram a ser checadas.`
			: `${closedFor}. As fontes ativas dela entram na fila agora.`,
	].join('\n');
	return { html, buttons: [[{ text: 'Abrir na loja', url: `https://${store.domain}/` }]] };
}
