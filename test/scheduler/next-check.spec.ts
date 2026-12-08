import { describe, expect, it } from 'vitest';
import type { SourceState } from '../../src/db/types';
import { baseInterval, nextCheckAt, withJitter } from '../../src/scheduler/next-check';

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

function ok(state: Partial<SourceState>) {
	const full: SourceState = { priceCents: 10000, pixPriceCents: null, listPriceCents: null, available: true, stock: 10, ...state };
	return { outcome: 'ok' as const, state: full };
}

describe('baseInterval: checagem ok', () => {
	it.each([
		['disponível com estoque folgado', { stock: 10 }, 30 * MINUTE],
		['disponível sem estoque conhecido', { stock: null }, 30 * MINUTE],
		['estoque 4, ainda folgado', { stock: 4 }, 30 * MINUTE],
		['estoque 3, baixo', { stock: 3 }, 10 * MINUTE],
		['estoque 1, baixo', { stock: 1 }, 10 * MINUTE],
		['esgotado', { available: false, stock: 0 }, 120 * MINUTE],
		['esgotado sem estoque conhecido', { available: false, stock: null }, 120 * MINUTE],
	])('%s', (_, state, expected) => {
		expect(baseInterval(ok(state))).toBe(expected);
	});

	it('o módulo da loja pode trocar só o intervalo de esgotado', () => {
		expect(baseInterval(ok({ available: false, stock: 0 }), 30 * MINUTE)).toBe(30 * MINUTE);
		expect(baseInterval(ok({ stock: 1 }), 30 * MINUTE)).toBe(10 * MINUTE);
		expect(baseInterval(ok({ stock: 10 }), 5 * MINUTE)).toBe(30 * MINUTE);
		expect(baseInterval({ outcome: 'product_removed', failCount: 10 }, 30 * MINUTE)).toBe(2 * HOUR);
	});
});

describe('baseInterval: falhas', () => {
	it('espera dobra a cada falha seguida, de 15 min até 6 h', () => {
		const waits = [1, 2, 3, 4, 5, 6, 7, 50].map((failCount) => baseInterval({ outcome: 'network_error', failCount }));
		expect(waits).toEqual([15 * MINUTE, 30 * MINUTE, HOUR, 2 * HOUR, 4 * HOUR, 6 * HOUR, 6 * HOUR, 6 * HOUR]);
	});

	it.each([['blocked'], ['module_broken'], ['unknown_page']] as const)('%s segue a mesma espera', (outcome) => {
		expect(baseInterval({ outcome, failCount: 3 })).toBe(HOUR);
	});

	it('produto removido para de crescer em 2 h', () => {
		const waits = [1, 4, 5, 10].map((failCount) => baseInterval({ outcome: 'product_removed', failCount }));
		expect(waits).toEqual([15 * MINUTE, 2 * HOUR, 2 * HOUR, 2 * HOUR]);
	});

	it('suspeita de loja fechada não tem espera crescente', () => {
		expect(baseInterval({ outcome: 'store_closed', failCount: 0 })).toBe(15 * MINUTE);
		expect(baseInterval({ outcome: 'store_closed', failCount: 4 })).toBe(15 * MINUTE);
	});
});

describe('withJitter', () => {
	it('varia até 15% para cada lado', () => {
		expect(withJitter(100 * MINUTE, () => 0)).toBe(85 * MINUTE);
		expect(withJitter(100 * MINUTE, () => 0.5)).toBe(100 * MINUTE);
		expect(withJitter(100 * MINUTE, () => 0.9999999)).toBe(115 * MINUTE);
	});
});

describe('nextCheckAt', () => {
	it('soma o intervalo, com a variação, ao momento da checagem', () => {
		expect(nextCheckAt(ok({ stock: 2 }), 1_000_000, () => 0.5)).toBe(1_000_000 + 10 * MINUTE);
		expect(nextCheckAt({ outcome: 'blocked', failCount: 1 }, 1_000_000, () => 0)).toBe(1_000_000 + 12.75 * MINUTE);
	});
});
