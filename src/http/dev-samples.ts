/**
 * Mensagens de exemplo da rota POST /dev/telegram: uma de cada tipo de alerta,
 * com dados fictícios, montadas pelas mesmas funções dos alertas de verdade.
 */
import {
	sourceAlertMessage,
	sourceFailingMessage,
	storeBlockedMessage,
	storeClosedMessage,
	storeReopenedMessage,
} from '../alerts/messages';
import type { NewBaseline } from '../alerts/rules';
import { suspectReading } from '../check/reading-checks';
import type { SourceWithStore } from '../db/sources';
import type { Product, Snapshot } from '../db/types';
import { healthAlertMessage, telegramBackMessage } from '../report/messages';
import type { TelegramMessage } from '../telegram/client';
import type { ProductView } from '../telegram/views/common';
import { listPageMessage, panelCardMessage, panelHistoryMessage } from '../telegram/views/panel';

const HOUR = 60 * 60 * 1000;

/** Foto de exemplo para as mensagens de teste (é só um marcador de posição). */
const SAMPLE_PHOTO = 'https://placehold.co/600x800.jpg';
/** Página HTML no lugar da foto: o Telegram recusa, e a mensagem tem que chegar só com o texto. */
const BROKEN_PHOTO = 'https://example.com/foto.jpg';

/** O motivo que a checagem daria para a troca de grade, com o texto de verdade. */
function gridChange(before: string[], after: string[]): NewBaseline {
	const sizes = (labels: string[]) => labels.map((label) => ({ label, available: true }));
	return suspectReading(sizes(before), sizes(after)) ?? { kind: 'other_grid', reason: '' };
}

/** Produto e fonte fictícios para as amostras do painel. Id 0: os botões respondem que o produto não existe. */
function sampleView(now: number, id: number, name: string, photo: string | null, active = true): ProductView {
	const product: Product = { id, name, desiredSize: '42', targetPriceCents: null, active, createdAt: now - 7 * 24 * HOUR };
	const source: SourceWithStore = {
		id,
		productId: id,
		storeId: 0,
		url: 'https://example.com/produto/calca',
		sizeLabel: '42',
		active: true,
		nextCheckAt: now + 20 * 60 * 1000,
		lastCheckedAt: now - 10 * 60 * 1000,
		failCount: 0,
		lastOutcome: 'ok',
		lastError: null,
		priceCents: 21000,
		pixPriceCents: 19950,
		listPriceCents: 26000,
		available: true,
		stock: 2,
		imageUrl: photo,
		imagePageUrl: null,
		pageAt: null,
		notifyAttempts: 0,
		pendingAlert: null,
		lostAlert: null,
		sizeMissingSince: null,
		suspectCount: 0,
		suspectVariantIds: null,
		jumpSeenAt: null,
		jumpSeenValue: null,
		anchorPixCents: 19950,
		anchorCardCents: 21000,
		mySizes: null,
		createdAt: now - 7 * 24 * HOUR,
		store: {
			id: 0,
			name: 'Loja Exemplo',
			domain: 'example.com',
			status: 'open',
			statusSince: now,
			nextCheckAt: null,
			blockStreak: 0,
			blockedUntil: null,
			lastReadAt: now,
			lastCheckedAt: null,
			homeCheckedAt: null,
			errorStreak: 0,
		},
	};
	return { product, sources: [source] };
}

/** Uma peça de cada estado, com nome curto e comprido, para ver no celular onde o botão corta. */
function sampleList(now: number): ProductView[] {
	const soldOut = sampleView(now, 0, 'Camisa de linho manga curta com bolso', null);
	soldOut.sources[0].available = false;
	const failing = sampleView(now, 0, 'Jaqueta de exemplo', null);
	failing.sources[0].lastOutcome = 'network_error';
	return [
		sampleView(now, 0, 'Calça de exemplo', null),
		// O maior nome que cabe inteiro, e um que encolhe.
		sampleView(now, 0, 'Camiseta oversized preta listra', null),
		sampleView(now, 0, 'Camiseta de algodão com estampa nas costas', null),
		soldOut,
		failing,
		sampleView(now, 0, 'Boné de exemplo', null, false),
	];
}

/** Quatro dias iguais, que viram uma linha, e duas mudanças no mesmo dia. */
function sampleHistory(now: number): Snapshot[] {
	const snapshot = (hoursAgo: number, stock: number): Snapshot => ({
		id: 0,
		sourceId: 0,
		checkedAt: now - hoursAgo * HOUR,
		priceCents: 21000,
		pixPriceCents: 19950,
		listPriceCents: null,
		available: stock > 0,
		stock: stock > 0 ? stock : null,
		sizes: [{ label: '42', available: stock > 0, ...(stock > 0 && { stock }) }],
	});
	return [snapshot(0, 2), snapshot(24, 2), snapshot(48, 2), snapshot(72, 2), snapshot(96, 0), snapshot(97, 1), snapshot(120, 0)];
}

/**
 * Com `photo`, o cartão do painel usa essa foto no lugar da de exemplo: dá
 * para ver, antes do deploy, como o Telegram mostra a prévia de uma foto de
 * loja de verdade.
 */
export function sampleMessages(now: number, photo: string = SAMPLE_PHOTO): TelegramMessage[] {
	const store = { name: 'Loja Exemplo', domain: 'example.com' };
	const ctx = {
		// Nenhum produto nem fonte tem id 0: os botões das amostras respondem que eles não existem.
		product: { id: 0, name: 'Calça de exemplo' },
		store,
		source: { id: 0, url: 'https://example.com/produto/calca', sizeLabel: '42' },
	};
	const card = sampleView(now, 0, 'Calça de exemplo', photo);
	// A loja entregou uma cópia antiga da página: o cartão e o alerta de reposição dizem de quando.
	const pageAt = now - 3 * HOUR;
	card.sources[0].pageAt = pageAt;
	return [
		{
			html: [
				'<b>Teste do StockSniffer</b>',
				'O bot consegue falar com você. As próximas mensagens são exemplos de cada alerta, com dados fictícios.',
				'A segunda vem com foto. A terceira aponta para uma foto que não existe e deve chegar só com o texto.',
			].join('\n'),
		},
		sourceAlertMessage(
			ctx,
			{ priceCents: 21000, pixPriceCents: 19950, listPriceCents: 26000, available: true, stock: 1 },
			[{ type: 'restock' }, { type: 'low_stock', stock: 1 }],
			{ imageUrl: SAMPLE_PHOTO, stalePage: { pageAt, now } },
		),
		sourceAlertMessage(
			ctx,
			{ priceCents: 21000, pixPriceCents: 19950, listPriceCents: 26000, available: true, stock: 5 },
			[
				{
					type: 'price_drop',
					kind: 'pix',
					fromCents: 22680,
					toCents: 19950,
					lowestEver: true,
					promo: { listPriceCents: 26000, priceCents: 21000 },
				},
				{ type: 'target_price', targetCents: 20000, price: { kind: 'pix', cents: 19950 } },
			],
			{ imageUrl: BROKEN_PHOTO },
		),
		// Salto de preço que valeu sem a página dizer a moeda.
		sourceAlertMessage(
			ctx,
			{ priceCents: 21000, pixPriceCents: null, listPriceCents: null, available: true, stock: null },
			[{ type: 'price_drop', kind: 'card', fromCents: 42000, toCents: 21000, lowestEver: true }],
			{ currencyUnverified: true },
		),
		sourceAlertMessage(ctx, { priceCents: 21000, pixPriceCents: 19950, listPriceCents: null, available: false, stock: null }, [
			{ type: 'size_missing', labels: ['42'], since: now - 2 * 24 * HOUR, onPage: ['P', 'M', 'G', 'GG'] },
		]),
		sourceAlertMessage(ctx, { priceCents: 21000, pixPriceCents: 19950, listPriceCents: null, available: false, stock: null }, [
			{ type: 'new_baseline', ...gridChange(['40', '42', '44'], ['P', 'M', 'G']) },
			{ type: 'size_missing', labels: ['42'], since: now, onPage: ['P', 'M', 'G'] },
		]),
		sourceFailingMessage(ctx, {
			outcome: 'unknown_page',
			error: {
				message: 'página sem marcadores de produto',
				status: 200,
				finalUrl: 'https://example.com/produto/calca',
				title: 'Página nova',
			},
			failCount: 3,
		}),
		// Erro do próprio robô, no lugar de uma falha da página.
		sourceFailingMessage(ctx, { outcome: 'robot_error', error: { message: 'erro de exemplo' }, failCount: 3 }),
		storeBlockedMessage({ ...store, id: 0, status: 'open', lastReadAt: now - 12 * HOUR, productCount: 3 }),
		storeClosedMessage(store, { closedUrl: 'https://example.com/password', since: now - 2 * HOUR }),
		storeReopenedMessage(store, { closedForMs: 3 * HOUR + 20 * 60 * 1000, reopenedAt: now }),
		telegramBackMessage(now - 3 * HOUR),
		// A conferência das 9h com as falhas que se arrastam e os erros do robô.
		healthAlertMessage([
			{ kind: 'source_error', product: ctx.product, storeName: store.name, failCount: 3 },
			{ kind: 'store_error', storeName: store.name, errorStreak: 3 },
			{
				kind: 'still_failing',
				storeName: 'Loja de Teste',
				products: [ctx.product, { id: 0, name: 'Camisa de exemplo' }],
				since: now - 26 * HOUR,
				outcomes: ['module_broken'],
			},
			{
				kind: 'still_failing',
				storeName: 'Loja de Teste',
				products: [ctx.product],
				since: null,
				outcomes: ['unknown_page'],
			},
		]),
		// Fonte com dois tamanhos: o alerta mostra cada um com o seu estoque.
		sourceAlertMessage(
			{ ...ctx, source: { ...ctx.source, sizeLabel: 'M|G' } },
			{
				priceCents: 15000,
				pixPriceCents: null,
				listPriceCents: null,
				available: true,
				stock: 4,
				availableSizes: ['M'],
				sizes: [
					{ label: 'M', available: true, stock: 4 },
					{ label: 'G', available: false, stock: null },
				],
			},
			[{ type: 'restock', sizes: ['M'] }],
		),
		// O painel do /lista: a página da lista, o histórico e o cartão depois do Checar, com a foto como prévia de link.
		listPageMessage(sampleList(now), 0, now),
		panelHistoryMessage(
			card.product,
			[
				{
					source: card.sources[0],
					snapshots: sampleHistory(now),
					truncated: false,
					lowest: { lowestPixCents: 19950, lowestCardCents: 21000, recentPixCents: 19950, recentCardCents: 21000 },
				},
			],
			0,
		),
		panelCardMessage(card, new Map(), 0, now, [
			{ source: card.sources[0], report: { sourceId: 0, outcome: 'ok', snapshotRecorded: false, nextCheckAt: now + HOUR } },
		]),
	];
}
