/** As telas do painel do /lista: a lista, o cartão, o histórico e a remoção. Funções puras. */
import { escapeHtml } from '../../alerts/messages';
import { LIST_PAGE_SIZE } from '../../config';
import type { AlertType, Product } from '../../db/types';
import { formatDateTime } from '../../lib/time';
import { panelButton, panelListButton } from '../callbacks';
import type { InlineButton, TelegramMessage } from '../client';
import { type ProductView, productTitle, rows, sourceSummary } from './common';
import {
	type SourceCheck,
	type SourceHistory,
	checkResultLines,
	historyMessage,
	photoOf,
	removeConfirmMessage,
	statusHtml,
} from './product';

/** Quantas páginas o painel tem e qual delas mostrar: a pedida, ou a última, se a lista encolheu desde o toque. */
export function listPage(total: number, page: number): { page: number; pages: number } {
	const pages = Math.max(1, Math.ceil(total / LIST_PAGE_SIZE));
	return { page: Math.min(Math.max(page, 0), pages - 1), pages };
}

/**
 * Uma página do painel do /lista: o estado de cada produto, um botão por
 * produto e a navegação. Tudo o que se toca nele edita a mesma mensagem.
 */
export function listPageMessage(views: readonly ProductView[], requestedPage: number, now: number): TelegramMessage {
	if (views.length === 0) return { html: 'Nenhum produto cadastrado.', buttons: [[panelListButton('Atualizar', 0)]] };
	const { page, pages } = listPage(views.length, requestedPage);
	const shown = views.slice(page * LIST_PAGE_SIZE, (page + 1) * LIST_PAGE_SIZE);
	const count = views.length === 1 ? '1 produto' : `${views.length} produtos`;
	const header = pages > 1 ? `<b>${count}</b> · página ${page + 1} de ${pages}` : `<b>${count}</b>`;
	const blocks = shown.map(({ product, sources }) =>
		[
			`${productTitle(product)}${product.active ? '' : ' · pausado'}`,
			...sources.map((s) => `${escapeHtml(s.store.name)}: ${sourceSummary(s, now)}`),
		].join('\n'),
	);
	const nav = [
		...(page > 0 ? [panelListButton('‹ Anterior', page - 1)] : []),
		panelListButton('Atualizar', page),
		...(page < pages - 1 ? [panelListButton('Próxima ›', page + 1)] : []),
	];
	return {
		html: [header, ...blocks].join('\n\n'),
		buttons: [...shown.map(({ product }) => [panelButton(`#${product.id} ${product.name}`, 'card', product.id, page)]), nav],
	};
}

/**
 * O cartão do produto no painel: o texto do /status, a foto como prévia de
 * link (para a mensagem continuar editável) e as ações. Com `checks` (depois
 * do Checar), o resultado da checagem vem no topo, para o toque ter resposta
 * mesmo quando nada muda.
 */
export function panelCardMessage(
	view: ProductView,
	activeAlerts: ReadonlyMap<number, ReadonlySet<AlertType>>,
	page: number,
	now: number,
	checks?: readonly SourceCheck[],
): TelegramMessage {
	const { product, sources } = view;
	const id = product.id;
	const buttons: InlineButton[][] = [
		...rows(
			sources.map((s): InlineButton => ({ text: sources.length === 1 ? 'Abrir na loja' : `Abrir na ${s.store.name}`, url: s.url })),
			2,
		),
		[panelButton('Checar', 'check', id, page), panelButton('Histórico', 'history', id, page)],
		[panelButton(product.active ? 'Pausar' : 'Retomar', 'toggle', id, page), panelButton('Remover', 'remove', id, page)],
		[panelListButton('‹ Voltar', page)],
	];
	const previewUrl = photoOf(view);
	const result = checks ? [`<b>Checado agora</b> (${formatDateTime(now)})`, ...checkResultLines(checks), ''] : [];
	const html = [...result, statusHtml(view, activeAlerts, now)].join('\n');
	return { html, buttons, ...(previewUrl && { previewUrl }) };
}

/** O histórico no painel, com o Voltar para o cartão. */
export function panelHistoryMessage(product: Product, histories: readonly SourceHistory[], page: number): TelegramMessage {
	return { ...historyMessage(product, histories), buttons: [[panelButton('‹ Voltar', 'card', product.id, page)]] };
}

/** A confirmação da remoção no painel. Cancelar volta para o cartão. */
export function panelRemoveMessage(product: Product, page: number): TelegramMessage {
	return {
		html: removeConfirmMessage(product).html,
		buttons: [[panelButton('Remover', 'confirm_remove', product.id, page), panelButton('Cancelar', 'card', product.id, page)]],
	};
}
