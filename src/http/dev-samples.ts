/**
 * Mensagens de exemplo da rota POST /dev/telegram: uma de cada tipo de alerta,
 * com dados fictícios, montadas pelas mesmas funções dos alertas de verdade.
 */
import { sourceAlertMessage, sourceFailingMessage, storeClosedMessage, storeReopenedMessage } from '../alerts/messages';
import type { TelegramMessage } from '../telegram/client';

const HOUR = 60 * 60 * 1000;

export function sampleMessages(now: number): TelegramMessage[] {
	const store = { name: 'Loja Exemplo', domain: 'example.com' };
	const ctx = {
		product: { id: 0, name: 'Calça de exemplo' },
		store,
		source: { url: 'https://example.com/produto/calca', sizeLabel: '42' },
	};
	return [
		{
			html: '<b>Teste do StockSniffer</b>\nO bot consegue falar com você. As próximas mensagens são exemplos de cada alerta, com dados fictícios.',
		},
		sourceAlertMessage(ctx, { priceCents: 26242, pixPriceCents: 24930, listPriceCents: 34990, available: true, stock: 1 }, [
			{ type: 'restock' },
			{ type: 'low_stock', stock: 1 },
		]),
		sourceAlertMessage(ctx, { priceCents: 26242, pixPriceCents: 24930, listPriceCents: 34990, available: true, stock: 5 }, [
			{ type: 'price_drop', kind: 'pix', fromCents: 28254, toCents: 24930, lowestEver: true },
			{ type: 'target_price', targetCents: 25000, price: { kind: 'pix', cents: 24930 } },
			{ type: 'promo', listPriceCents: 34990, previousListPriceCents: null },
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
		storeClosedMessage(store, { closedUrl: 'https://example.com/password', since: now - 2 * HOUR }),
		storeReopenedMessage(store, 3 * HOUR + 20 * 60 * 1000),
	];
}
