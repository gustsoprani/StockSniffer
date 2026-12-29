/** O que as telas do bot têm em comum: rótulos e as linhas de produto, preço, tamanho e bloqueio. Funções puras, no HTML do Telegram. */
import { escapeHtml, sizeReadingsText } from '../../alerts/messages';
import type { SourceWithStore } from '../../db/sources';
import type { AlertType, Outcome, Product, SizeReading, Store } from '../../db/types';
import { formatBrl } from '../../lib/money';
import { sizeLabelText } from '../../lib/size-label';
import { formatDateTime } from '../../lib/time';
import { openStoreButton, pauseButton, resumeButton } from '../callbacks';
import type { InlineButton, TelegramMessage } from '../client';

/** Limite de uma mensagem. O Telegram conta o texto sem as tags, então medir o HTML deixa folga. */
export const MESSAGE_MAX_LENGTH = 4096;

export interface ProductView {
	product: Product;
	sources: SourceWithStore[];
}

export const OUTCOME_LABELS: Record<Outcome, string> = {
	ok: 'ok',
	store_closed: 'loja fechada',
	product_removed: 'produto fora do ar',
	blocked: 'robô bloqueado',
	module_broken: 'o módulo não conseguiu ler a página',
	unknown_page: 'página desconhecida',
	network_error: 'erro de rede',
	suspect: 'leitura que não bate com a anterior',
};

export const ALERT_LABELS: Record<AlertType, string> = {
	target_price: 'preço-alvo',
	price_drop: 'queda de preço',
	restock: 'reposição',
	low_stock: 'estoque baixo',
	cheapest_source: 'fonte mais barata',
	source_failing: 'fonte com problema',
	store_closed: 'loja fechada',
	store_reopened: 'loja reabriu',
	size_missing: 'tamanho sumido da página',
	new_baseline: 'leitura nova como base',
	store_blocked: 'loja bloqueando o robô',
};

export function text(plain: string): TelegramMessage {
	return { html: escapeHtml(plain) };
}

export function productTitle(product: Product): string {
	return `<b>#${product.id} ${escapeHtml(product.name)}</b>`;
}

export function productLine(product: Product): string {
	const target = product.targetPriceCents !== null ? `alvo ${formatBrl(product.targetPriceCents)}` : 'sem preço-alvo';
	return [escapeHtml(capitalize(sizeLabelText(product.desiredSize))), target, ...(product.active ? [] : ['pausado'])].join(' · ');
}

/** O último estado conhecido da fonte numa linha, mais o problema, se houver. */
export function sourceSummary(s: SourceWithStore, now: number): string {
	if (s.store.status === 'closed') return `loja fechada desde ${formatDateTime(s.store.statusSince)}`;
	const parts: string[] = [];
	if (s.priceCents !== null) {
		parts.push(
			escapeHtml(mySizesText(s.available ?? false, s.stock, s.mySizes)),
			pricesText({ priceCents: s.priceCents, pixPriceCents: s.pixPriceCents }),
		);
	}
	const blockedUntil = activeBlock(s.store, now);
	if (s.lastOutcome === null) parts.push('ainda não checada');
	// Com a loja em espera, o bloqueio aparece uma vez só, com o fim da espera.
	else if (s.lastOutcome !== 'ok' && !(s.lastOutcome === 'blocked' && blockedUntil !== null)) {
		parts.push(`última checagem: ${OUTCOME_LABELS[s.lastOutcome]}`);
	}
	if (blockedUntil !== null) parts.push(`loja bloqueando o robô até ${formatDateTime(blockedUntil)}`);
	if (!s.active) parts.push('fonte pausada');
	return parts.join(' · ');
}

/** "Abrir na loja" de cada fonte e "Pausar" (ou "Retomar"). Com uma fonte só, tudo numa linha, como nos alertas. */
export function productButtons({ product, sources }: ProductView): InlineButton[][] {
	const toggle = product.active ? pauseButton(product.id) : resumeButton(product.id);
	if (sources.length === 1) return [[openStoreButton(sources[0].url), toggle]];
	return [...sources.map((s): InlineButton[] => [{ text: `Abrir na ${s.store.name}`, url: s.url }]), [toggle]];
}

export function rows<T>(items: readonly T[], perRow: number): T[][] {
	const result: T[][] = [];
	for (let i = 0; i < items.length; i += perRow) result.push(items.slice(i, i + perRow));
	return result;
}

/** A fonte está na fila do Cron: produto e fonte ativos, loja aberta. */
export function isScheduled(product: Product, s: SourceWithStore): boolean {
	return product.active && s.active && s.store.status === 'open';
}

/** Quando a fonte volta de fato: com a loja em espera, o Cron só pega a fonte no fim da espera. */
export function nextVisitAt(s: SourceWithStore): number {
	return Math.max(s.nextCheckAt, s.store.blockedUntil ?? 0);
}

/**
 * Até quando a loja está em espera por bloquear o robô, ou null. O fim da espera
 * só sai do banco na visita seguinte, que não vem com a peça pausada.
 */
export function activeBlock(store: Pick<Store, 'blockedUntil'>, now: number): number | null {
	return store.blockedUntil !== null && store.blockedUntil > now ? store.blockedUntil : null;
}

export function when(at: number, now: number): string {
	return at <= now ? 'na fila agora' : formatDateTime(at);
}

/** O meu tamanho, ou cada um dos meus tamanhos quando a fonte tem mais de um e já houve leitura com todos. */
export function mySizesText(available: boolean, stock: number | null, sizes: readonly SizeReading[] | null | undefined): string {
	return sizes ? sizeReadingsText(sizes) : sizeText(available, stock);
}

export function sizeText(available: boolean, stock: number | null): string {
	if (!available) return 'esgotado';
	if (stock === null) return 'disponível';
	return stock === 1 ? '1 unidade' : `${stock} unidades`;
}

export function pricesText(p: { priceCents: number; pixPriceCents: number | null }): string {
	const card = `cartão ${formatBrl(p.priceCents)}`;
	return p.pixPriceCents !== null ? `Pix ${formatBrl(p.pixPriceCents)} · ${card}` : card;
}

export function capitalize(text: string): string {
	return text.charAt(0).toUpperCase() + text.slice(1);
}
