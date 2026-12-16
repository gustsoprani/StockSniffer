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
import { suspectReading } from '../check/reading-checks';
import type { TelegramMessage } from '../telegram/client';

const HOUR = 60 * 60 * 1000;

/** Foto de exemplo para as mensagens de teste (é só um marcador de posição). */
const SAMPLE_PHOTO = 'https://placehold.co/600x800.jpg';
/** Página HTML no lugar da foto: o Telegram recusa, e a mensagem tem que chegar só com o texto. */
const BROKEN_PHOTO = 'https://example.com/foto.jpg';

/** O motivo que a checagem daria para a troca de grade, com o texto de verdade. */
function gridChange(before: string[], after: string[]): string {
	const sizes = (labels: string[]) => labels.map((label) => ({ label, available: true }));
	return suspectReading(sizes(before), sizes(after)) ?? '';
}

export function sampleMessages(now: number): TelegramMessage[] {
	const store = { name: 'Loja Exemplo', domain: 'example.com' };
	const ctx = {
		// Nenhum produto nem fonte tem id 0: os botões das amostras respondem que eles não existem.
		product: { id: 0, name: 'Calça de exemplo' },
		store,
		source: { id: 0, url: 'https://example.com/produto/calca', sizeLabel: '42' },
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
				{
					type: 'price_drop',
					kind: 'pix',
					fromCents: 28254,
					toCents: 24930,
					lowestEver: true,
					promo: { listPriceCents: 34990, priceCents: 26242 },
				},
				{ type: 'target_price', targetCents: 25000, price: { kind: 'pix', cents: 24930 } },
			],
			BROKEN_PHOTO,
		),
		sourceAlertMessage(ctx, { priceCents: 26242, pixPriceCents: 24930, listPriceCents: null, available: false, stock: null }, [
			{ type: 'size_missing', labels: ['42'], since: now - 2 * 24 * HOUR, onPage: ['P', 'M', 'G', 'GG'] },
		]),
		sourceAlertMessage(ctx, { priceCents: 26242, pixPriceCents: 24930, listPriceCents: null, available: false, stock: null }, [
			{ type: 'new_baseline', reason: gridChange(['40', '42', '44'], ['P', 'M', 'G']) },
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
		storeBlockedMessage(store, { streak: 6, until: now + 6 * HOUR, error: { message: 'HTTP 429' }, waiting: 2 }),
		storeClosedMessage(store, { closedUrl: 'https://example.com/password', since: now - 2 * HOUR }),
		storeReopenedMessage(store, 3 * HOUR + 20 * 60 * 1000),
	];
}
