import { describe, expect, it } from 'vitest';
import { findSize, missingSizeLabels, shouldRecordSnapshot, toSourceState } from '../../src/check/source-state';
import { SNAPSHOT_MAX_AGE_MS } from '../../src/config';
import type { Snapshot, SourceState } from '../../src/db/types';
import { parseNuvemshop } from '../../src/stores/nuvemshop';
import { parseUoou } from '../../src/stores/uoou';
import nuvemshopPerSize from '../fixtures/nuvemshop-precos-por-tamanho.html?raw';
import nuvemshopProduct from '../fixtures/nuvemshop-produto.html?raw';
import partial from '../fixtures/uoou-produto-parcial.html?raw';

const HOUR = 60 * 60 * 1000;
const T0 = Date.UTC(2026, 10, 30, 12, 0, 0);

describe('missingSizeLabels', () => {
	const sizes = parseUoou(partial).sizes;

	it('os meus tamanhos que não aparecem na página, sem diferenciar maiúsculas', () => {
		expect(missingSizeLabels(sizes, '42')).toEqual([]);
		expect(missingSizeLabels(sizes, ' 42 |56|GG')).toEqual(['56', 'GG']);
		expect(missingSizeLabels([{ label: 'gg', available: false }], 'GG')).toEqual([]);
	});
});

describe('findSize', () => {
	const sizes = [
		{ label: ' M ', available: true, stock: 1 },
		{ label: 'GG', available: false, stock: 0 },
	];

	it('acha pelo rótulo, sem diferenciar maiúsculas nem espaços nas pontas', () => {
		expect(findSize(sizes, 'm')).toBe(sizes[0]);
		expect(findSize(sizes, ' gg ')).toBe(sizes[1]);
	});

	it('undefined quando o rótulo não existe', () => {
		expect(findSize(sizes, 'G')).toBeUndefined();
	});
});

describe('toSourceState', () => {
	const snap = parseUoou(partial);

	it('preços da página e a situação do meu tamanho', () => {
		expect(toSourceState(snap, '42')).toEqual({
			priceCents: 20000,
			pixPriceCents: 19000,
			listPriceCents: 23530,
			available: true,
			stock: 2,
		});
	});

	it('meu tamanho esgotado', () => {
		expect(toSourceState(snap, '44')).toMatchObject({ available: false, stock: 0 });
	});

	it('tamanho que não aparece na página conta como esgotado, sem estoque conhecido', () => {
		expect(toSourceState(snap, 'GG')).toMatchObject({ available: false, stock: null });
	});

	it('sem Pix nem "De", os dois ficam nulos', () => {
		const noPix = { ...snap, pixPriceCents: undefined, listPriceCents: undefined };
		expect(toSourceState(noPix, '42')).toMatchObject({ pixPriceCents: null, listPriceCents: null });
	});
});

describe('shouldRecordSnapshot', () => {
	const STATE: SourceState = { priceCents: 20000, pixPriceCents: 19000, listPriceCents: 23530, available: true, stock: 2 };

	/** Último snapshot gravado: o mesmo estado de STATE, gravado em T0. */
	function previous(overrides: Partial<Snapshot> = {}): Snapshot {
		return {
			id: 1,
			sourceId: 1,
			checkedAt: T0,
			...STATE,
			sizes: [{ label: '42', available: true, stock: 2 }],
			...overrides,
		};
	}

	it('grava a primeira checagem da fonte', () => {
		expect(shouldRecordSnapshot(null, STATE, T0)).toBe(true);
	});

	it('não grava quando nada mudou', () => {
		expect(shouldRecordSnapshot(previous(), STATE, T0 + HOUR)).toBe(false);
	});

	it.each<[string, Partial<SourceState>]>([
		['preço do cartão', { priceCents: 18800 }],
		['Pix', { pixPriceCents: 26500 }],
		['"De"', { listPriceCents: 39990 }],
		['disponibilidade', { available: false, stock: 0 }],
		['estoque do meu tamanho', { stock: 1 }],
	])('grava quando muda: %s', (_field, change) => {
		expect(shouldRecordSnapshot(previous(), { ...STATE, ...change }, T0 + HOUR)).toBe(true);
	});

	it.each<[string, Partial<SourceState>]>([
		['Pix some (produto esgotou inteiro)', { pixPriceCents: null }],
		['"De" some (acabou a promoção)', { listPriceCents: null }],
	])('grava quando um preço vira nulo: %s', (_case, change) => {
		expect(shouldRecordSnapshot(previous(), { ...STATE, ...change }, T0 + HOUR)).toBe(true);
	});

	it('grava quando um preço nulo ganha valor', () => {
		const noPix = previous({ pixPriceCents: null });
		expect(shouldRecordSnapshot(noPix, STATE, T0 + HOUR)).toBe(true);
	});

	it('não grava quando só o estoque de outro tamanho mudou', () => {
		const otherSizes = previous({ sizes: [{ label: '48', available: true, stock: 5 }] });
		expect(shouldRecordSnapshot(otherSizes, STATE, T0 + HOUR)).toBe(false);
	});

	it('vários tamanhos: grava quando o estoque passa de um tamanho para outro, mesmo com a soma igual', () => {
		const before = [
			{ label: '42', available: true, stock: 2 },
			{ label: '44', available: true, stock: 1 },
		];
		const after = [
			{ label: '42', available: true, stock: 1 },
			{ label: '44', available: true, stock: 2 },
		];
		const prev = previous({ stock: 3 });
		expect(shouldRecordSnapshot(prev, { ...STATE, stock: 3, sizes: after }, T0 + HOUR, before)).toBe(true);
		expect(shouldRecordSnapshot(prev, { ...STATE, stock: 3, sizes: before }, T0 + HOUR, before)).toBe(false);
	});

	it('sem mudança, grava quando o último registro completa 24 h', () => {
		expect(shouldRecordSnapshot(previous(), STATE, T0 + SNAPSHOT_MAX_AGE_MS - 1)).toBe(false);
		expect(shouldRecordSnapshot(previous(), STATE, T0 + SNAPSHOT_MAX_AGE_MS)).toBe(true);
	});
});

describe('toSourceState com vários tamanhos', () => {
	// P 2, M 3, G 2, GG 1, XG 0 (esgotado); preço igual em todos.
	const productBody = parseNuvemshop(nuvemshopProduct);
	// Tudo esgotado; P R$ 200,00, GG R$ 225,16.
	const perSizePrices = parseNuvemshop(nuvemshopPerSize);

	it('fica disponível se qualquer um estiver, com o maior estoque entre os que dá para comprar', () => {
		expect(toSourceState(productBody, 'GG|XG')).toMatchObject({ available: true, stock: 1, availableSizes: ['GG'] });
		expect(toSourceState(productBody, 'P|M')).toMatchObject({ available: true, stock: 3, availableSizes: ['P', 'M'] });
		// Um deles sem o número: não dá para saber qual é o maior.
		const unknown = productBody.sizes.map((s) => (s.label === 'M' ? { label: 'M', available: true } : s));
		expect(toSourceState({ ...productBody, sizes: unknown }, 'P|M')).toMatchObject({ available: true, stock: null });
	});

	it('todos esgotados: indisponível, sem tamanho com estoque', () => {
		expect(toSourceState(perSizePrices, 'P|GG')).toMatchObject({ available: false, stock: 0, availableSizes: [] });
	});

	it('com preço por tamanho, vale o mais barato dos meus', () => {
		expect(toSourceState(perSizePrices, 'GG|P')).toMatchObject({ priceCents: 20000, pixPriceCents: 19000, listPriceCents: 28805 });
	});

	it('um tamanho só continua sem availableSizes e sem sizes', () => {
		expect(toSourceState(productBody, 'GG')).not.toHaveProperty('availableSizes');
		expect(toSourceState(productBody, 'GG')).not.toHaveProperty('sizes');
	});

	it('cada um dos meus tamanhos, na ordem escolhida, com o próprio estoque', () => {
		expect(toSourceState(productBody, 'XG|GG').sizes).toEqual([
			{ label: 'XG', available: false, stock: 0 },
			{ label: 'GG', available: true, stock: 1 },
		]);
	});

	it('tamanho que sumiu da página não conta', () => {
		expect(toSourceState(productBody, 'XG|G3')).toMatchObject({ available: false, stock: 0 });
		// Na lista de cada tamanho, o que sumiu aparece como esgotado.
		expect(toSourceState(productBody, 'XG|G3').sizes?.[1]).toEqual({ label: 'G3', available: false, stock: null });
		expect(toSourceState(productBody, 'G3')).toMatchObject({ available: false, stock: null });
	});
});
