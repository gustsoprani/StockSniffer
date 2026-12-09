/**
 * Mensagens de exemplo da rota POST /dev/telegram: uma de cada tipo de alerta,
 * com dados fictícios, montadas pelas mesmas funções dos alertas de verdade.
 */
import { sourceAlertMessage, sourceFailingMessage, storeClosedMessage, storeReopenedMessage } from '../alerts/messages';
import type { TelegramMessage } from '../telegram/client';

const HOUR = 60 * 60 * 1000;

/** Foto de uma calça da Loja Uoou, a mesma da fixture de teste. */
const SAMPLE_PHOTO =
	'https://adaptive-images.uooucdn.com.br/tr:w-1100,h-1594,c-at_max,pr-true,q-90/a00001-teste00001/pv/62/72/8e/8546bfbdc2084556d8313c3abe.jpg';
/** Página HTML no lugar da foto: o Telegram recusa, e a mensagem tem que chegar só com o texto. */
const BROKEN_PHOTO = 'https://example.com/foto.jpg';

export function sampleMessages(now: number): TelegramMessage[] {
	const store = { name: 'Loja Exemplo', domain: 'example.com' };
	const ctx = {
		// Nenhum produto tem id 0: o "Pausar" das amostras responde que o produto não existe.
		product: { id: 0, name: 'Calça de exemplo' },
		store,
		source: { url: 'https://example.com/produto/calca', sizeLabel: '42' },
	};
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
			{ priceCents: 26242, pixPriceCents: 24930, listPriceCents: 34990, available: true, stock: 1 },
			[{ type: 'restock' }, { type: 'low_stock', stock: 1 }],
			SAMPLE_PHOTO,
		),
		sourceAlertMessage(
			ctx,
			{ priceCents: 26242, pixPriceCents: 24930, listPriceCents: 34990, available: true, stock: 5 },
			[
				{ type: 'price_drop', kind: 'pix', fromCents: 28254, toCents: 24930, lowestEver: true },
				{ type: 'target_price', targetCents: 25000, price: { kind: 'pix', cents: 24930 } },
				{ type: 'promo', listPriceCents: 34990, previousListPriceCents: null },
			],
			BROKEN_PHOTO,
		),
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
