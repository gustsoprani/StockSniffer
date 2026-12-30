/** As telas do painel do /lista: a lista, o cartão, o histórico e a remoção. Funções puras. */
import { referencePrice } from '../../alerts/rules';
import { LIST_PAGE_SIZE } from '../../config';
import type { AlertType, Product } from '../../db/types';
import { formatAmount } from '../../lib/money';
import { formatDateTime } from '../../lib/time';
import { panelButton, panelListButton } from '../callbacks';
import type { InlineButton, TelegramMessage } from '../client';
import { type ProductView, activeBlock, rows } from './common';
import {
	type SourceCheck,
	type SourceHistory,
	checkProblemLines,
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

type ListStatus = 'available' | 'sold_out' | 'problem' | 'paused';

const STATUS_SYMBOLS: Record<ListStatus, string> = { available: '🟢', sold_out: '🔴', problem: '⚠️', paused: '⏸️' };

/** Explica os símbolos, com palavras curtas para caber numa linha do celular. */
const LIST_LEGEND = '🟢 tem · 🔴 esgotou · ⚠️ falha · ⏸️ pausada';

/**
 * Tamanho do texto do botão na lista, em caracteres. O celular corta o fim do
 * que não cabe, que é onde está o preço, então quem encolhe é o nome. Cabe um
 * nome de 31 caracteres com o preço, que ocupam uns 300 pontos com a letra do
 * Telegram; o botão tem de 310 a 350 num celular de 390 pontos de largura.
 */
const LIST_BUTTON_MAX_LENGTH = 43;

/** O produto num símbolo só. Com mais de um link, basta um deles ter o meu tamanho. */
function listStatus({ product, sources }: ProductView, now: number): ListStatus {
	const watched = sources.filter((s) => s.active);
	if (!product.active || (sources.length > 0 && watched.length === 0)) return 'paused';
	const readable = watched.filter((s) => s.lastOutcome === 'ok' && s.store.status === 'open' && activeBlock(s.store, now) === null);
	if (readable.some((s) => s.available)) return 'available';
	return watched.length > 0 && readable.length === watched.length ? 'sold_out' : 'problem';
}

/** O menor preço entre os links, do mesmo jeito que os alertas comparam (o Pix, se a loja tiver). Os que têm o meu tamanho vêm antes. */
function listPrice({ sources }: ProductView): number | null {
	const priced = sources.flatMap((s) =>
		s.priceCents === null
			? []
			: [{ available: s.available, cents: referencePrice({ priceCents: s.priceCents, pixPriceCents: s.pixPriceCents }).cents }],
	);
	const available = priced.filter((p) => p.available);
	const candidates = available.length > 0 ? available : priced;
	return candidates.length === 0 ? null : Math.min(...candidates.map((p) => p.cents));
}

/** `🟢 Nome da peça · 90,00`. Sem o "R$", para sobrar espaço para o nome: peças da mesma linha só mudam no fim dele. */
function listButtonText(view: ProductView, now: number): string {
	const price = listPrice(view);
	const start = `${STATUS_SYMBOLS[listStatus(view, now)]} `;
	const end = price === null ? '' : ` · ${formatAmount(price)}`;
	return `${start}${shorten(view.product.name, LIST_BUTTON_MAX_LENGTH - start.length - end.length)}${end}`;
}

function shorten(name: string, max: number): string {
	const chars = [...name];
	if (chars.length <= max) return name;
	const cut = chars.slice(0, max - 1).join('');
	return `${cut.trimEnd()}…`;
}

/**
 * Uma página do painel do /lista: um botão por produto, com o estado e o
 * preço, e a navegação. O nome fica só no botão, para achar a peça e tocar
 * nela sem ler duas vezes. Tudo o que se toca aqui edita a mesma mensagem.
 */
export function listPageMessage(views: readonly ProductView[], requestedPage: number, now: number): TelegramMessage {
	if (views.length === 0) return { html: 'Nenhum produto cadastrado.', buttons: [[panelListButton('Atualizar', 0)]] };
	const { page, pages } = listPage(views.length, requestedPage);
	const shown = views.slice(page * LIST_PAGE_SIZE, (page + 1) * LIST_PAGE_SIZE);
	const count = views.length === 1 ? '1 produto' : `${views.length} produtos`;
	const available = views.filter((view) => listStatus(view, now) === 'available').length;
	const header = [
		`<b>${count}</b>`,
		`${available === 0 ? 'nenhum' : available} com o seu tamanho`,
		...(pages > 1 ? [`página ${page + 1} de ${pages}`] : []),
	].join(' · ');
	const nav = [
		...(page > 0 ? [panelListButton('‹ Anterior', page - 1)] : []),
		panelListButton('Atualizar', page),
		...(page < pages - 1 ? [panelListButton('Próxima ›', page + 1)] : []),
	];
	return {
		html: `${header}\n${LIST_LEGEND}`,
		buttons: [...shown.map((view) => [panelButton(listButtonText(view, now), 'card', view.product.id, page)]), nav],
	};
}

/**
 * O cartão do produto no painel: o texto do /status, a foto como prévia de
 * link (para a mensagem continuar editável) e as ações. Com `checks` (depois
 * do Checar), o topo diz a hora da checagem, para o toque ter resposta mesmo
 * quando nada muda, e o que deu errado. O que deu certo já está no cartão.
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
		[panelButton('Preço-alvo', 'target', id, page), panelButton('Tamanhos', 'sizes', id, page)],
		[panelButton(product.active ? 'Pausar' : 'Retomar', 'toggle', id, page), panelButton('Remover', 'remove', id, page)],
		[panelListButton('‹ Voltar', page)],
	];
	const previewUrl = photoOf(view);
	const result = checks ? [`<b>Checado agora</b> (${formatDateTime(now)})`, ...checkProblemLines(checks), ''] : [];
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
		buttons: [
			[
				{ ...panelButton('Remover', 'confirm_remove', product.id, page), style: 'danger' },
				panelButton('Cancelar', 'card', product.id, page),
			],
		],
	};
}
