/** Texto dos alertas no HTML do Telegram. Funções puras. */
import type { LastError, Outcome, Product, Source, SourceState, Store } from '../db/types';
import { formatBrl } from '../lib/money';
import { sizeLabelText } from '../lib/size-label';
import { formatDateTime, formatDuration } from '../lib/time';
import { pauseButton } from '../telegram/callbacks';
import type { InlineButton, TelegramMessage } from '../telegram/client';
import type { SourceTrigger } from './rules';

/** O HTML do Telegram só exige escapar `&`, `<` e `>`; as aspas entram por causa do `href`. */
const HTML_ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };

export function escapeHtml(text: string): string {
	return text.replace(/[&<>"]/g, (c) => HTML_ESCAPES[c]);
}

export interface SourceContext {
	product: Pick<Product, 'id' | 'name'>;
	store: Pick<Store, 'name'>;
	source: Pick<Source, 'url' | 'sizeLabel'>;
}

function triggerLine(trigger: SourceTrigger): string {
	switch (trigger.type) {
		case 'restock':
			return trigger.sizes?.length ? `Voltou ao estoque: ${trigger.sizes.join(', ')}` : 'Voltou ao estoque';
		case 'low_stock':
			return trigger.stock <= 1 ? 'Última unidade' : `Últimas ${trigger.stock} unidades`;
		case 'target_price':
			return `Chegou no preço-alvo de ${formatBrl(trigger.targetCents)}`;
		case 'price_drop': {
			const percent = Math.round(((trigger.fromCents - trigger.toCents) / trigger.fromCents) * 100);
			const what = trigger.kind === 'pix' ? 'O preço no Pix' : 'O preço';
			const lowest = trigger.lowestEver ? ', o menor desde o início do monitoramento' : '';
			return `${what} caiu ${percent}%: de ${formatBrl(trigger.fromCents)} para ${formatBrl(trigger.toCents)}${lowest}`;
		}
		case 'promo':
			return trigger.previousListPriceCents === null
				? 'Entrou em promoção'
				: `A promoção mudou: o preço "De" era ${formatBrl(trigger.previousListPriceCents)}`;
	}
}

function units(stock: number): string {
	return stock === 1 ? '1 unidade' : `${stock} unidades`;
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
 * gatilho, na ordem recebida. Com `photoUrl`, a mensagem leva a foto da peça.
 */
export function sourceAlertMessage(
	ctx: SourceContext,
	state: SourceState,
	triggers: readonly SourceTrigger[],
	photoUrl?: string,
): TelegramMessage {
	const lines = triggers.map(triggerLine);
	const details = [
		sourceHeader(ctx),
		...(state.pixPriceCents !== null ? [`Pix: ${formatBrl(state.pixPriceCents)}`] : []),
		`Cartão: ${formatBrl(state.priceCents)}`,
		...(state.listPriceCents !== null ? [`De: ${formatBrl(state.listPriceCents)}`] : []),
		...(state.stock !== null ? [`Estoque: ${units(state.stock)}`] : []),
		// Fonte com vários tamanhos: o alerta diz qual deles dá para comprar.
		...(state.availableSizes?.length ? [`Com estoque: ${escapeHtml(state.availableSizes.join(', '))}`] : []),
	];
	const html = [`<b>${escapeHtml(ctx.product.name)}</b>`, ...lines.map(escapeHtml), '', ...details].join('\n');
	return { html, buttons: sourceButtons(ctx), ...(photoUrl && { photoUrl }) };
}

function failureDetail(outcome: Exclude<Outcome, 'ok' | 'store_closed'>, error: LastError): string {
	switch (outcome) {
		case 'module_broken':
			return `O módulo da loja não conseguiu ler a página (${error.message}).`;
		case 'unknown_page': {
			const title = error.title ? `título "${error.title}"` : 'sem título';
			return `A página não parece de produto: HTTP ${error.status ?? '?'}, ${title}, URL final ${error.finalUrl ?? '?'}.`;
		}
		case 'blocked':
			return `A loja bloqueou o robô (${error.message}).`;
		case 'product_removed':
			return `O produto saiu do ar (${error.message}). A fonte continua sendo checada, porque a página pode voltar na reposição.`;
		case 'network_error':
			return `Erro de rede (${error.message}).`;
	}
}

/** Fonte com falhas seguidas. O texto depende do último resultado. */
export function sourceFailingMessage(
	ctx: SourceContext,
	failure: { outcome: Exclude<Outcome, 'ok' | 'store_closed'>; error: LastError; failCount: number },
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

export function storeReopenedMessage(store: Pick<Store, 'name' | 'domain'>, closedForMs: number): TelegramMessage {
	const html = [
		`<b>Loja reabriu: ${escapeHtml(store.name)}</b>`,
		`Ficou fechada por ${formatDuration(closedForMs)}. As fontes dela entram na fila agora.`,
	].join('\n');
	return { html, buttons: [[{ text: 'Abrir na loja', url: `https://${store.domain}/` }]] };
}
