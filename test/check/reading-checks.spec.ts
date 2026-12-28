import { describe, expect, it } from 'vitest';
import { jumpValue, suspectReading, valueJump } from '../../src/check/reading-checks';
import type { SizeState, SourceState } from '../../src/db/types';

function sizes(...specs: Array<string | [label: string, variantId: string]>): SizeState[] {
	return specs.map((spec) =>
		typeof spec === 'string' ? { label: spec, available: true } : { label: spec[0], available: true, variantId: spec[1] },
	);
}

describe('suspectReading', () => {
	it('sem grade anterior, não há com o que comparar', () => {
		expect(suspectReading([], sizes('P', 'M'))).toBeNull();
	});

	it('um tamanho em comum basta, mesmo com o resto da grade trocado', () => {
		expect(suspectReading(sizes('40', '42', '44'), sizes('42', 'P', 'M'))).toBeNull();
	});

	it('o rótulo é comparado sem maiúsculas nem espaços nas pontas', () => {
		expect(suspectReading(sizes('gg '), sizes('GG'))).toBeNull();
	});

	it('nenhum tamanho em comum: diz a grade de antes e a de agora', () => {
		expect(suspectReading(sizes('40', '42', '44'), sizes('P', 'M', 'G'))).toEqual({
			kind: 'other_grid',
			reason: 'nenhum tamanho em comum (antes: 40, 42, 44; agora: P, M, G)',
		});
	});

	it('página sem tamanho nenhum depois de uma com tamanhos é suspeita', () => {
		expect(suspectReading(sizes('P', 'M'), [])?.reason).toBe('nenhum tamanho em comum (antes: P, M; agora: nenhum)');
	});

	it('rótulos trocados com os mesmos ids: é a loja renomeando, não suspeita', () => {
		expect(suspectReading(sizes(['40', '1'], ['42', '2']), sizes(['M', '1'], ['G', '2']))).toBeNull();
	});

	it('os mesmos tamanhos com outros ids: suspeita, com os ids da leitura', () => {
		expect(suspectReading(sizes(['P', '1'], ['M', '2']), sizes(['P', '7'], ['M', '8'], 'G'))).toEqual({
			kind: 'new_ids',
			reason: 'os mesmos tamanhos com outros ids na loja (P, M)',
			variantIds: 'P=7|M=8|G=',
		});
	});

	it('um id que se manteve basta', () => {
		expect(suspectReading(sizes(['P', '1'], ['M', '2']), sizes(['P', '7'], ['M', '2']))).toBeNull();
	});

	it('só contam os tamanhos com id nas duas leituras: na Uoou, o esgotado fica sem id', () => {
		// 42 e 44 esgotaram (perderam o id) e o 46 voltou com um id novo.
		const before = sizes(['42', '1'], ['44', '2'], '46');
		const after = sizes('42', '44', ['46', '3']);
		expect(suspectReading(before, after)).toBeNull();
	});
});

describe('valueJump', () => {
	const BASE: SourceState = { priceCents: 30000, pixPriceCents: 28000, listPriceCents: null, available: true, stock: 5 };
	const GRID = sizes('P', 'M');
	const state = (overrides: Partial<SourceState>) => ({ ...BASE, ...overrides });

	it('antes da primeira checagem ok, nada', () => {
		expect(valueJump(null, BASE, GRID)).toBeNull();
	});

	it('o preço de referência caindo 50% ou mais', () => {
		expect(valueJump(BASE, state({ pixPriceCents: 14000 }), GRID)).toBe('price_drop');
		expect(valueJump(BASE, state({ pixPriceCents: 14001 }), GRID)).toBeNull();
	});

	it('o preço de referência subindo 100% ou mais', () => {
		expect(valueJump(BASE, state({ pixPriceCents: 56000 }), GRID)).toBe('price_rise');
		expect(valueJump(BASE, state({ pixPriceCents: 55999 }), GRID)).toBeNull();
	});

	it('compara Pix com Pix e cartão com cartão: o Pix que some não é salto', () => {
		expect(valueJump(BASE, state({ pixPriceCents: null, priceCents: 10000 }), GRID)).toBeNull();
		const card = state({ pixPriceCents: null });
		expect(valueJump(card, state({ pixPriceCents: null, priceCents: 15000 }), GRID)).toBe('price_drop');
	});

	it('a peça inteira esgotou com o meu tamanho disponível antes', () => {
		const soldOut = state({ available: false, stock: 0 });
		expect(
			valueJump(BASE, soldOut, [
				{ label: 'P', available: false },
				{ label: 'M', available: false },
			]),
		).toBe('sold_out');
	});

	it('só o meu tamanho esgotou: venda comum', () => {
		const soldOut = state({ available: false, stock: 0 });
		expect(
			valueJump(BASE, soldOut, [
				{ label: 'P', available: false },
				{ label: 'M', available: true },
			]),
		).toBeNull();
	});

	it('o meu tamanho já estava esgotado: nada', () => {
		const soldOut = state({ available: false, stock: 0 });
		expect(valueJump(soldOut, soldOut, [{ label: 'P', available: false }])).toBeNull();
	});
});

describe('jumpValue', () => {
	const STATE: SourceState = { priceCents: 30000, pixPriceCents: 9990, listPriceCents: null, available: true, stock: 5 };

	it('mudança de preço: o tipo, a forma de pagamento e o preço de referência', () => {
		const pix = jumpValue('price_drop', STATE);
		expect(jumpValue('price_drop', { ...STATE, stock: 1, listPriceCents: 40000 })).toBe(pix);
		expect(jumpValue('price_drop', { ...STATE, pixPriceCents: 9900 })).not.toBe(pix);
		expect(jumpValue('price_rise', STATE)).not.toBe(pix);
		expect(jumpValue('price_drop', { ...STATE, priceCents: 9990, pixPriceCents: null })).not.toBe(pix);
	});

	it('peça esgotada: o preço não entra', () => {
		const soldOut = { ...STATE, available: false, stock: 0 };
		expect(jumpValue('sold_out', soldOut)).toBe(jumpValue('sold_out', { ...soldOut, pixPriceCents: 5000 }));
	});
});
