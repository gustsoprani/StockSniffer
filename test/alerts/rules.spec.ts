import { describe, expect, it } from 'vitest';
import { type SourceAlertInput, lostAlertAfter, pendingAfterFailure, planSourceAlerts, referencePrice } from '../../src/alerts/rules';
import { NO_PRICE_HISTORY, type PriceHistory } from '../../src/db/snapshots';
import type { AlertType, SourceState } from '../../src/db/types';

const DAY = 24 * 60 * 60 * 1000;
const NOW = 1_800_000_000_000;

/** Meu tamanho disponível, com 5 unidades, Pix e "De". */
const BASE: SourceState = { priceCents: 30000, pixPriceCents: 28500, listPriceCents: 35000, available: true, stock: 5 };

function state(overrides: Partial<SourceState> = {}): SourceState {
	return { ...BASE, ...overrides };
}

/** Histórico com o menor preço desde o início e, se for outro, o dos últimos 7 dias. */
function lowest(pixCents: number, cardCents: number, recent: Partial<PriceHistory> = {}): PriceHistory {
	return { lowestPixCents: pixCents, lowestCardCents: cardCents, recentPixCents: pixCents, recentCardCents: cardCents, ...recent };
}

function plan(overrides: Partial<SourceAlertInput> = {}) {
	return planSourceAlerts({
		previous: BASE,
		current: BASE,
		targetPriceCents: null,
		history: lowest(28500, 30000),
		active: new Set<AlertType>(),
		...overrides,
	});
}

const types = (p: ReturnType<typeof plan>) => p.notify.map((t) => t.type);

describe('referencePrice', () => {
	it('é o Pix quando existe; senão, o cartão', () => {
		expect(referencePrice(BASE)).toEqual({ kind: 'pix', cents: 28500 });
		expect(referencePrice(state({ pixPriceCents: null }))).toEqual({ kind: 'card', cents: 30000 });
	});
});

describe('planSourceAlerts', () => {
	it('sem mudança, nada', () => {
		expect(plan()).toEqual({ notify: [], open: [], clear: [], anchor: { pixCents: 28500, cardCents: 30000 } });
	});

	describe('primeira checagem', () => {
		it('só grava a linha de base: o estoque baixo abre em silêncio', () => {
			const p = plan({
				previous: null,
				current: state({ stock: 2 }),
				history: NO_PRICE_HISTORY,
			});
			expect(p.notify).toEqual([]);
			expect(p.open).toEqual([{ type: 'low_stock', value: '2' }]);
		});

		it('o preço-alvo é a exceção: avisa se o preço já está abaixo', () => {
			const p = plan({ previous: null, targetPriceCents: 29000 });
			expect(p.notify).toEqual([{ type: 'target_price', targetCents: 29000, price: { kind: 'pix', cents: 28500 } }]);
			expect(p.open).toEqual([{ type: 'target_price', value: '28500' }]);
		});
	});

	describe('preço-alvo', () => {
		it('não repete enquanto estiver ativo e encerra quando o preço sobe', () => {
			expect(types(plan({ targetPriceCents: 29000, active: new Set(['target_price']) }))).toEqual([]);
			expect(plan({ targetPriceCents: 28000, active: new Set(['target_price']) }).clear).toEqual(['target_price']);
		});

		it('vale o preço igual ao alvo', () => {
			expect(types(plan({ targetPriceCents: 28500 }))).toEqual(['target_price']);
		});

		it('com o meu tamanho esgotado, não avisa e encerra o ativo', () => {
			const soldOut = state({ available: false, stock: 0 });
			expect(types(plan({ current: soldOut, targetPriceCents: 29000 }))).toEqual([]);
			expect(plan({ current: soldOut, targetPriceCents: 29000, active: new Set(['target_price']) }).clear).toEqual(['target_price']);
		});
	});

	describe('estoque baixo', () => {
		it('avisa ao chegar em 2 unidades, uma vez só', () => {
			expect(plan({ current: state({ stock: 2 }) })).toMatchObject({
				notify: [{ type: 'low_stock', stock: 2 }],
				open: [{ type: 'low_stock', value: '2' }],
			});
			expect(types(plan({ current: state({ stock: 1 }), active: new Set(['low_stock']) }))).toEqual([]);
		});

		it('3 unidades não é estoque baixo; encerra o ativo', () => {
			expect(types(plan({ current: state({ stock: 3 }) }))).toEqual([]);
			expect(plan({ current: state({ stock: 3 }), active: new Set(['low_stock']) }).clear).toEqual(['low_stock']);
		});

		it('esgotar encerra o alerta, e loja que não mostra estoque nunca avisa', () => {
			expect(plan({ current: state({ available: false, stock: 0 }), active: new Set(['low_stock']) }).clear).toEqual(['low_stock']);
			expect(types(plan({ current: state({ stock: null }) }))).toEqual([]);
		});
	});

	describe('reposição', () => {
		it('avisa quando o meu tamanho volta, junto com o estoque baixo', () => {
			const p = plan({ previous: state({ available: false, stock: 0 }), current: state({ stock: 1 }) });
			expect(types(p)).toEqual(['restock', 'low_stock']);
		});

		it('na reposição não sai queda de preço: a mensagem já traz os preços', () => {
			const p = plan({ previous: state({ available: false, stock: 0, pixPriceCents: 30000 }), current: state({ pixPriceCents: 20000 }) });
			expect(types(p)).toEqual(['restock']);
		});
	});

	describe('queda de preço', () => {
		it('sem âncora gravada, compara com a checagem anterior e avisa a partir de 3%', () => {
			expect(types(plan({ current: state({ pixPriceCents: 27646 }) }))).toEqual([]); // 2,99%
			expect(plan({ current: state({ pixPriceCents: 27645 }) }).notify).toEqual([
				{
					type: 'price_drop',
					kind: 'pix',
					fromCents: 28500,
					toCents: 27645,
					lowestEver: true,
					promo: { listPriceCents: 35000, priceCents: 30000 },
				},
			]);
		});

		it('destaca só quando é o menor desde o início', () => {
			const history = lowest(25000, 30000);
			expect(plan({ current: state({ pixPriceCents: 26000 }), history }).notify).toMatchObject([{ lowestEver: false }]);
			// Voltar ao menor preço que já houve não é um recorde.
			expect(plan({ current: state({ pixPriceCents: 25000 }), history }).notify).toMatchObject([{ lowestEver: false }]);
			expect(plan({ current: state({ pixPriceCents: 24999 }), history }).notify).toMatchObject([{ lowestEver: true }]);
		});

		it('compara Pix com Pix e cartão com cartão', () => {
			// O Pix voltou depois de sumir: o Pix novo é menor que o cartão antigo, mas não é queda.
			expect(types(plan({ previous: state({ pixPriceCents: null }), current: state({ pixPriceCents: 25000 }) }))).toEqual([]);
			const noPix = state({ pixPriceCents: null, listPriceCents: null });
			expect(plan({ previous: noPix, current: { ...noPix, priceCents: 27000 } }).notify).toEqual([
				{ type: 'price_drop', kind: 'card', fromCents: 30000, toCents: 27000, lowestEver: true },
			]);
		});

		it('com o meu tamanho esgotado, não avisa', () => {
			const soldOut = state({ available: false, stock: 0 });
			expect(types(plan({ previous: soldOut, current: { ...soldOut, pixPriceCents: 20000 } }))).toEqual([]);
		});
	});

	describe('âncora da queda', () => {
		/** Uma checagem com a âncora gravada e o Pix da checagem anterior e da atual. */
		function step(anchorPix: number, previousPix: number, currentPix: number) {
			return plan({
				previous: state({ pixPriceCents: previousPix }),
				current: state({ pixPriceCents: currentPix }),
				anchor: { pixCents: anchorPix, cardCents: 30000 },
				history: lowest(20000, 30000),
			});
		}

		it('a queda aos poucos soma: 300, 295, 290 avisa com a âncora em 300', () => {
			const a = step(30000, 30000, 29500);
			expect(a).toMatchObject({ notify: [], anchor: { pixCents: 30000 } });
			const b = step(30000, 29500, 29000);
			expect(b.notify).toMatchObject([{ type: 'price_drop', fromCents: 30000, toCents: 29000 }]);
			// A mensagem saiu com 290: a âncora vira 290.
			expect(b.anchor).toEqual({ pixCents: 29000, cardCents: 30000 });
		});

		it('a subida sem mensagem não mexe na âncora: 320 e a volta a 300 não avisam, 281 avisa', () => {
			expect(step(29000, 29000, 32000)).toMatchObject({ notify: [], anchor: { pixCents: 29000 } });
			expect(step(29000, 32000, 30000)).toMatchObject({ notify: [], anchor: { pixCents: 29000 } });
			expect(step(29000, 30000, 28100).notify).toMatchObject([{ fromCents: 29000, toCents: 28100 }]);
		});

		describe('preço acima da âncora há 7 dias', () => {
			/** O último aviso saiu com o Pix a 200; o preço voltou a 285 e ficou lá. */
			const peak = (currentPix: number, recentPixCents: number | null) =>
				plan({
					current: state({ pixPriceCents: currentPix }),
					anchor: { pixCents: 20000, cardCents: 30000 },
					history: lowest(20000, 30000, { recentPixCents }),
				});

			it('a âncora sobe para o menor preço do período, mesmo sem mensagem', () => {
				expect(peak(28500, 28500)).toMatchObject({ notify: [], anchor: { pixCents: 28500, cardCents: 30000 } });
			});

			it('a segunda promoção avisa, comparada com ele', () => {
				const p = peak(22000, 28500);
				expect(p.notify).toMatchObject([{ type: 'price_drop', fromCents: 28500, toCents: 22000, lowestEver: false }]);
				expect(p.anchor.pixCents).toBe(22000);
			});

			it('pico mais curto que isso: a mesma promoção de volta não avisa de novo', () => {
				expect(peak(20000, 20000)).toMatchObject({ notify: [], anchor: { pixCents: 20000 } });
			});

			it('menor preço recente abaixo da âncora não baixa ela: a queda aos poucos continua somando', () => {
				const p = plan({
					current: state({ pixPriceCents: 27800 }),
					anchor: { pixCents: 28500, cardCents: 30000 },
					history: lowest(27800, 30000),
				});
				expect(p).toMatchObject({ notify: [], anchor: { pixCents: 28500 } });
			});

			it('Pix e cartão sobem cada um pelo seu; sem Pix no período, o dele fica', () => {
				const p = plan({
					current: state({ pixPriceCents: null }),
					anchor: { pixCents: 20000, cardCents: 21000 },
					history: lowest(20000, 21000, { recentPixCents: null, recentCardCents: 30000 }),
				});
				expect(p).toMatchObject({ notify: [], anchor: { pixCents: 20000, cardCents: 30000 } });
			});
		});

		it('qualquer mensagem leva a âncora para os preços que mostrou', () => {
			const p = plan({
				previous: state({ pixPriceCents: 32000 }),
				current: state({ pixPriceCents: 32000, priceCents: 33000, stock: 2 }),
				anchor: { pixCents: 29000, cardCents: 30000 },
			});
			expect(types(p)).toEqual(['low_stock']);
			expect(p.anchor).toEqual({ pixCents: 32000, cardCents: 33000 });
		});

		it('a reposição também: a queda não sai logo depois dela com o mesmo preço', () => {
			const p = plan({
				previous: state({ available: false, stock: 0 }),
				current: state({ pixPriceCents: 25000 }),
				anchor: { pixCents: 28500, cardCents: 30000 },
			});
			expect(types(p)).toEqual(['restock']);
			expect(p.anchor.pixCents).toBe(25000);
		});

		it('o Pix que some não apaga a âncora dele', () => {
			const fullySoldOut = state({ available: false, stock: 0, pixPriceCents: null, listPriceCents: null });
			const p = plan({ previous: BASE, current: fullySoldOut, anchor: { pixCents: 28500, cardCents: 30000 } });
			expect(p.anchor).toEqual({ pixCents: 28500, cardCents: 30000 });
		});

		it('mensagem sem o Pix também não: a âncora dele fica, e a queda conta quando ele voltar', () => {
			const noPix = state({ stock: 2, pixPriceCents: null });
			const p = plan({ current: noPix, anchor: { pixCents: 28500, cardCents: 31000 } });
			expect(types(p)).toEqual(['low_stock', 'price_drop']);
			expect(p.anchor).toEqual({ pixCents: 28500, cardCents: 30000 });
		});

		it('sem âncora, a checagem anterior vale e é gravada; sem as duas, o preço atual', () => {
			expect(plan({ current: state({ pixPriceCents: 29000 }) }).anchor).toEqual({ pixCents: 28500, cardCents: 30000 });
			expect(plan({ previous: null }).anchor).toEqual({ pixCents: 28500, cardCents: 30000 });
			// O Pix apareceu agora: começa nele, sem aviso.
			const p = plan({
				previous: state({ pixPriceCents: null }),
				current: state({ pixPriceCents: 25000 }),
				anchor: { pixCents: null, cardCents: 30000 },
			});
			expect(p).toMatchObject({ notify: [], anchor: { pixCents: 25000, cardCents: 30000 } });
		});
	});

	describe('promoção', () => {
		it('o "De" sozinho, novo ou trocado, não avisa', () => {
			expect(types(plan({ previous: state({ listPriceCents: null }) }))).toEqual([]);
			expect(types(plan({ current: state({ listPriceCents: 39900 }) }))).toEqual([]);
		});

		it('vai junto da queda só quando o "De" é maior que o preço do cartão', () => {
			const drop = state({ pixPriceCents: 25000 });
			expect(plan({ current: drop }).notify[0]).toMatchObject({ promo: { listPriceCents: 35000, priceCents: 30000 } });
			expect(plan({ current: { ...drop, listPriceCents: 30000 } }).notify[0]).not.toHaveProperty('promo');
			expect(plan({ current: { ...drop, listPriceCents: null } }).notify[0]).not.toHaveProperty('promo');
		});
	});

	it('a fonte voltou a dar ok: encerra o alerta de problema em silêncio', () => {
		expect(plan({ active: new Set(['source_failing']) })).toMatchObject({ notify: [], open: [], clear: ['source_failing'] });
	});
});

describe('planSourceAlerts com vários tamanhos', () => {
	const gg = state({ priceCents: 18000, pixPriceCents: 17100, availableSizes: ['GG'] });
	const ggXg = state({ priceCents: 16000, pixPriceCents: 15200, availableSizes: ['GG', 'XG'] });

	it('outro tamanho voltou: é reposição dele, e a queda de preço que veio junto não vira alerta', () => {
		const p = plan({ previous: gg, current: ggXg, previousAvailableSizes: ['GG'] });
		expect(p.notify).toEqual([{ type: 'restock', sizes: ['XG'] }]);
	});

	it('com os mesmos tamanhos disponíveis, a queda de preço continua valendo', () => {
		const cheaper = state({ ...ggXg, priceCents: 12900, pixPriceCents: 12255 });
		expect(types(plan({ previous: ggXg, current: cheaper, previousAvailableSizes: ['GG', 'XG'] }))).toEqual(['price_drop']);
	});

	it('um tamanho esgotou e o preço subiu: nada', () => {
		const p = plan({ previous: ggXg, current: gg, previousAvailableSizes: ['GG', 'XG'], history: lowest(15200, 16000) });
		expect(p.notify).toEqual([]);
	});

	it('estoque baixo: com os dois à venda, o aviso é por tamanho', () => {
		const low = plan({
			previous: ggXg,
			current: state({ ...ggXg, stock: 2 }),
			previousAvailableSizes: ['GG', 'XG'],
			history: lowest(15200, 16000),
		});
		expect(low.notify).toEqual([{ type: 'low_stock', stock: 2, perSize: true }]);
		const single = plan({
			previous: gg,
			current: state({ ...gg, stock: 2 }),
			previousAvailableSizes: ['GG'],
			history: lowest(17100, 18000),
		});
		expect(single.notify).toEqual([{ type: 'low_stock', stock: 2 }]);
	});

	it('voltou de tudo esgotado: a reposição diz quais tamanhos', () => {
		const p = plan({ previous: state({ available: false, availableSizes: [] }), current: gg, previousAvailableSizes: [] });
		expect(p.notify).toEqual([{ type: 'restock', sizes: ['GG'] }]);
	});
});

describe('avisos que não saíram', () => {
	const HOUR = 60 * 60 * 1000;
	const restock = { types: ['restock' as const], since: NOW };

	it('pendente: a hora é a da primeira falha enquanto o motivo é o mesmo', () => {
		expect(pendingAfterFailure(null, ['restock'], NOW)).toEqual(restock);
		expect(pendingAfterFailure(restock, ['restock', 'target_price'], NOW + HOUR)).toEqual({
			types: ['restock', 'target_price'],
			since: NOW,
		});
		expect(pendingAfterFailure(restock, ['price_drop'], NOW + HOUR)).toEqual({ types: ['price_drop'], since: NOW + HOUR });
	});

	it('perdido: o tipo pendente que esta checagem não repete', () => {
		expect(lostAlertAfter({ pendingAlert: null, lostAlert: null }, [])).toBeUndefined();
		expect(lostAlertAfter({ pendingAlert: restock, lostAlert: null }, [])).toEqual(restock);
		expect(lostAlertAfter({ pendingAlert: restock, lostAlert: null }, ['price_drop'])).toEqual(restock);
		const two = { types: ['price_drop' as const, 'target_price' as const], since: NOW };
		expect(lostAlertAfter({ pendingAlert: two, lostAlert: null }, ['price_drop'])).toEqual({ types: ['target_price'], since: NOW });
		expect(lostAlertAfter({ pendingAlert: two, lostAlert: null }, ['price_drop', 'target_price'])).toBeUndefined();
	});

	it('com reposição na mensagem, nada se perde: ela já conta a situação inteira', () => {
		const pendingAlert = { types: ['restock' as const, 'low_stock' as const], since: NOW };
		expect(lostAlertAfter({ pendingAlert, lostAlert: null }, ['restock'])).toBeUndefined();
	});

	it('soma com o que a conferência ainda não contou, sem repetir, com a hora mais antiga', () => {
		const lostAlert = { types: ['restock' as const], since: NOW - HOUR };
		const pendingAlert = { types: ['restock' as const, 'price_drop' as const], since: NOW };
		expect(lostAlertAfter({ pendingAlert, lostAlert }, [])).toEqual({ types: ['restock', 'price_drop'], since: NOW - HOUR });
	});
});

describe('planSourceAlerts: tamanho sumido', () => {
	const soldOut = state({ available: false, stock: null });
	const missing = (since: number) => ({ missing: ['52'], since, onPage: ['P', 'M', 'G'] });

	it('com menos de 2 dias fora da página, nada', () => {
		expect(plan({ previous: soldOut, current: soldOut, sizes: missing(NOW - DAY), now: NOW })).toMatchObject({
			notify: [],
			open: [],
			clear: [],
		});
	});

	it('com 2 dias, avisa uma vez, com os tamanhos da página', () => {
		const p = plan({ previous: soldOut, current: soldOut, sizes: missing(NOW - 2 * DAY), now: NOW });
		expect(p.notify).toEqual([{ type: 'size_missing', labels: ['52'], since: NOW - 2 * DAY, onPage: ['P', 'M', 'G'] }]);
		expect(p.open).toEqual([{ type: 'size_missing', value: '52' }]);
	});

	it('não repete enquanto estiver ativo', () => {
		const active = new Set<AlertType>(['size_missing']);
		expect(plan({ previous: soldOut, current: soldOut, sizes: missing(NOW - 9 * DAY), now: NOW, active }).notify).toEqual([]);
	});

	it('todos os tamanhos de volta à página: encerra em silêncio', () => {
		const active = new Set<AlertType>(['size_missing']);
		const back = { missing: [], since: NOW, onPage: ['P'] };
		expect(plan({ sizes: back, now: NOW, active })).toMatchObject({ notify: [], open: [], clear: ['size_missing'] });
	});

	it('vai depois dos alertas de compra na mesma mensagem', () => {
		const p = plan({
			previous: state({ available: false }),
			current: BASE,
			sizes: { ...missing(NOW - 3 * DAY), missing: ['54'] },
			now: NOW,
		});
		expect(types(p)).toEqual(['restock', 'size_missing']);
	});
});

describe('planSourceAlerts: leitura nova como base', () => {
	const newBaseline = { kind: 'other_grid' as const, reason: 'nenhum tamanho em comum (antes: 40, 42; agora: P, M)' };
	const newIds = { kind: 'new_ids' as const, reason: 'os mesmos tamanhos com outros ids na loja (P, M)' };

	it('avisa a troca depois do que muda a compra e não compara o preço', () => {
		const p = plan({ current: state({ stock: 2, pixPriceCents: 20000 }), targetPriceCents: 29000, newBaseline });
		expect(types(p)).toEqual(['low_stock', 'target_price', 'new_baseline']);
		expect(p.notify[2]).toEqual({ type: 'new_baseline', ...newBaseline });
		expect(p.anchor.pixCents).toBe(20000);
	});

	it('o meu tamanho estava esgotado e a grade nova tem ele: voltou ao estoque', () => {
		const p = plan({ previous: state({ available: false, stock: 0 }), newBaseline: newIds });
		expect(types(p)).toEqual(['restock', 'new_baseline']);
	});

	it('dois tamanhos: diz qual deles voltou', () => {
		const p = plan({ current: state({ availableSizes: ['P', 'M'] }), previousAvailableSizes: ['P'], newBaseline: newIds });
		expect(p.notify[0]).toEqual({ type: 'restock', sizes: ['M'] });
	});

	it('meu tamanho disponível antes e depois: só a troca', () => {
		expect(types(plan({ newBaseline: newIds }))).toEqual(['new_baseline']);
	});

	it('o meu tamanho fora da grade nova: o aviso de tamanho sumido sai junto, sem esperar os 2 dias', () => {
		const soldOut = state({ available: false, stock: null });
		const sizes = { missing: ['42'], since: NOW, onPage: ['P', 'M'] };
		const p = plan({ current: soldOut, sizes, now: NOW, newBaseline });
		expect(p.notify).toEqual([
			{ type: 'new_baseline', ...newBaseline },
			{ type: 'size_missing', labels: ['42'], since: NOW, onPage: ['P', 'M'] },
		]);
		expect(p.open).toEqual([{ type: 'size_missing', value: '42' }]);
	});
});
