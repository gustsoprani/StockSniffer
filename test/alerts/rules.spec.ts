import { describe, expect, it } from 'vitest';
import { type SourceAlertInput, planSourceAlerts, referencePrice } from '../../src/alerts/rules';
import type { AlertType, SourceState } from '../../src/db/types';

const DAY = 24 * 60 * 60 * 1000;
const NOW = 1_800_000_000_000;

/** Meu tamanho disponível, com 5 unidades, Pix e "De". */
const BASE: SourceState = { priceCents: 30000, pixPriceCents: 28500, listPriceCents: 35000, available: true, stock: 5 };

function state(overrides: Partial<SourceState> = {}): SourceState {
	return { ...BASE, ...overrides };
}

function plan(overrides: Partial<SourceAlertInput> = {}) {
	return planSourceAlerts({
		previous: BASE,
		current: BASE,
		targetPriceCents: null,
		history: { lowestPixCents: 28500, lowestCardCents: 30000 },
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
				history: { lowestPixCents: null, lowestCardCents: null },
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
			const esgotado = state({ available: false, stock: 0 });
			expect(types(plan({ current: esgotado, targetPriceCents: 29000 }))).toEqual([]);
			expect(plan({ current: esgotado, targetPriceCents: 29000, active: new Set(['target_price']) }).clear).toEqual(['target_price']);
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
			const history = { lowestPixCents: 25000, lowestCardCents: 30000 };
			expect(plan({ current: state({ pixPriceCents: 26000 }), history }).notify).toMatchObject([{ lowestEver: false }]);
		});

		it('compara Pix com Pix e cartão com cartão', () => {
			// O Pix voltou depois de sumir: o Pix novo é menor que o cartão antigo, mas não é queda.
			expect(types(plan({ previous: state({ pixPriceCents: null }), current: state({ pixPriceCents: 25000 }) }))).toEqual([]);
			const semPix = state({ pixPriceCents: null, listPriceCents: null });
			expect(plan({ previous: semPix, current: { ...semPix, priceCents: 27000 } }).notify).toEqual([
				{ type: 'price_drop', kind: 'card', fromCents: 30000, toCents: 27000, lowestEver: true },
			]);
		});

		it('com o meu tamanho esgotado, não avisa', () => {
			const esgotado = state({ available: false, stock: 0 });
			expect(types(plan({ previous: esgotado, current: { ...esgotado, pixPriceCents: 20000 } }))).toEqual([]);
		});
	});

	describe('âncora da queda', () => {
		/** Uma checagem com a âncora gravada e o Pix da checagem anterior e da atual. */
		function step(anchorPix: number, previousPix: number, currentPix: number) {
			return plan({
				previous: state({ pixPriceCents: previousPix }),
				current: state({ pixPriceCents: currentPix }),
				anchor: { pixCents: anchorPix, cardCents: 30000 },
				history: { lowestPixCents: 20000, lowestCardCents: 30000 },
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
			const esgotadoInteiro = state({ available: false, stock: 0, pixPriceCents: null, listPriceCents: null });
			const p = plan({ previous: BASE, current: esgotadoInteiro, anchor: { pixCents: 28500, cardCents: 30000 } });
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
			const queda = state({ pixPriceCents: 25000 });
			expect(plan({ current: queda }).notify[0]).toMatchObject({ promo: { listPriceCents: 35000, priceCents: 30000 } });
			expect(plan({ current: { ...queda, listPriceCents: 30000 } }).notify[0]).not.toHaveProperty('promo');
			expect(plan({ current: { ...queda, listPriceCents: null } }).notify[0]).not.toHaveProperty('promo');
		});
	});

	it('a fonte voltou a dar ok: encerra o alerta de problema em silêncio', () => {
		expect(plan({ active: new Set(['source_failing']) })).toMatchObject({ notify: [], open: [], clear: ['source_failing'] });
	});
});

describe('planSourceAlerts com vários tamanhos', () => {
	const gg = state({ priceCents: 17900, pixPriceCents: 17005, availableSizes: ['GG'] });
	const ggXg = state({ priceCents: 15900, pixPriceCents: 15105, availableSizes: ['GG', 'XG'] });

	it('outro tamanho voltou: é reposição dele, e a queda de preço que veio junto não vira alerta', () => {
		const p = plan({ previous: gg, current: ggXg, previousAvailableSizes: ['GG'] });
		expect(p.notify).toEqual([{ type: 'restock', sizes: ['XG'] }]);
	});

	it('com os mesmos tamanhos disponíveis, a queda de preço continua valendo', () => {
		const cheaper = state({ ...ggXg, priceCents: 12900, pixPriceCents: 12255 });
		expect(types(plan({ previous: ggXg, current: cheaper, previousAvailableSizes: ['GG', 'XG'] }))).toEqual(['price_drop']);
	});

	it('um tamanho esgotou e o preço subiu: nada', () => {
		expect(plan({ previous: ggXg, current: gg, previousAvailableSizes: ['GG', 'XG'] }).notify).toEqual([]);
	});

	it('voltou de tudo esgotado: a reposição diz quais tamanhos', () => {
		const p = plan({ previous: state({ available: false, availableSizes: [] }), current: gg, previousAvailableSizes: [] });
		expect(p.notify).toEqual([{ type: 'restock', sizes: ['GG'] }]);
	});
});

describe('planSourceAlerts: tamanho sumido', () => {
	const esgotado = state({ available: false, stock: null });
	const missing = (since: number) => ({ missing: ['52'], since, onPage: ['P', 'M', 'G'] });

	it('com menos de 2 dias fora da página, nada', () => {
		expect(plan({ previous: esgotado, current: esgotado, sizes: missing(NOW - DAY), now: NOW })).toMatchObject({
			notify: [],
			open: [],
			clear: [],
		});
	});

	it('com 2 dias, avisa uma vez, com os tamanhos da página', () => {
		const p = plan({ previous: esgotado, current: esgotado, sizes: missing(NOW - 2 * DAY), now: NOW });
		expect(p.notify).toEqual([{ type: 'size_missing', labels: ['52'], since: NOW - 2 * DAY, onPage: ['P', 'M', 'G'] }]);
		expect(p.open).toEqual([{ type: 'size_missing', value: '52' }]);
	});

	it('não repete enquanto estiver ativo', () => {
		const active = new Set<AlertType>(['size_missing']);
		expect(plan({ previous: esgotado, current: esgotado, sizes: missing(NOW - 9 * DAY), now: NOW, active }).notify).toEqual([]);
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
	const reason = 'nenhum tamanho em comum (antes: 40, 42; agora: P, M)';
	const FIRST = { previous: null, history: { lowestPixCents: null, lowestCardCents: null } };

	it('avisa a troca, antes de tudo, e vale como a primeira checagem', () => {
		const p = plan({ ...FIRST, current: state({ stock: 2 }), targetPriceCents: 29000, newBaseline: reason });
		expect(types(p)).toEqual(['new_baseline', 'target_price']);
		expect(p.notify[0]).toEqual({ type: 'new_baseline', reason });
		// O estoque baixo abre em silêncio, como na primeira checagem.
		expect(p.open).toEqual([
			{ type: 'target_price', value: '28500' },
			{ type: 'low_stock', value: '2' },
		]);
	});

	it('o meu tamanho fora da grade nova: o aviso de tamanho sumido sai junto, sem esperar os 2 dias', () => {
		const esgotado = state({ available: false, stock: null });
		const sizes = { missing: ['42'], since: NOW, onPage: ['P', 'M'] };
		const p = plan({ ...FIRST, current: esgotado, sizes, now: NOW, newBaseline: reason });
		expect(p.notify).toEqual([
			{ type: 'new_baseline', reason },
			{ type: 'size_missing', labels: ['42'], since: NOW, onPage: ['P', 'M'] },
		]);
		expect(p.open).toEqual([{ type: 'size_missing', value: '42' }]);
	});
});
