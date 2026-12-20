import { describe, expect, it } from 'vitest';
import type { SourceState } from '../../src/db/types';
import {
	baseInterval,
	jumpRecheckAt,
	nextCheckAt,
	notifyRetryAt,
	retryAfterMs,
	storeBlockedUntil,
	withJitter,
} from '../../src/scheduler/next-check';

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

	it('o módulo da loja pode trocar o intervalo com o tamanho disponível', () => {
		expect(baseInterval(ok({ stock: 10 }), undefined, HOUR)).toBe(HOUR);
		expect(baseInterval(ok({ stock: null }), undefined, HOUR)).toBe(HOUR);
		expect(baseInterval(ok({ available: false, stock: 0 }), undefined, HOUR)).toBe(120 * MINUTE);
		expect(baseInterval(ok({ stock: 1 }), undefined, HOUR)).toBe(10 * MINUTE);
		expect(baseInterval({ outcome: 'blocked', failCount: 1 }, undefined, HOUR)).toBe(HOUR);
	});
});

describe('retryAfterMs', () => {
	const now = Date.UTC(2026, 11, 14, 12, 0, 0);

	it('em segundos', () => {
		expect(retryAfterMs('120', now)).toBe(2 * MINUTE);
		expect(retryAfterMs(' 3600 ', now)).toBe(HOUR);
	});

	it('em data HTTP', () => {
		expect(retryAfterMs('Mon, 14 Dec 2026 13:30:00 GMT', now)).toBe(90 * MINUTE);
	});

	it.each([undefined, '', '0', 'logo', '-5', 'Mon, 14 Dec 2026 11:00:00 GMT'])('sem espera válida: %j', (value) => {
		expect(retryAfterMs(value, now)).toBeNull();
	});
});

describe('baseInterval: falhas', () => {
	it('espera dobra a cada falha seguida, de 15 min até 6 h', () => {
		const waits = [1, 2, 3, 4, 5, 6, 7, 50].map((failCount) => baseInterval({ outcome: 'network_error', failCount }));
		expect(waits).toEqual([15 * MINUTE, 30 * MINUTE, HOUR, 2 * HOUR, 4 * HOUR, 6 * HOUR, 6 * HOUR, 6 * HOUR]);
	});

	it.each([['module_broken'], ['unknown_page'], ['suspect']] as const)('%s segue a mesma espera', (outcome) => {
		expect(baseInterval({ outcome, failCount: 3 })).toBe(HOUR);
	});

	it('bloqueado começa no intervalo normal e dobra até 2 h', () => {
		const waits = [1, 2, 3, 4, 5].map((failCount) => baseInterval({ outcome: 'blocked', failCount }));
		expect(waits).toEqual([30 * MINUTE, HOUR, 2 * HOUR, 2 * HOUR, 2 * HOUR]);
	});

	it('bloqueado no módulo de 1 h (Shopify) nunca volta antes de 1 h', () => {
		const waits = [1, 2, 3, 4].map((failCount) => baseInterval({ outcome: 'blocked', failCount }, HOUR, HOUR));
		expect(waits).toEqual([HOUR, 2 * HOUR, 2 * HOUR, 2 * HOUR]);
	});

	it('o intervalo do módulo não muda a espera das outras falhas', () => {
		expect(baseInterval({ outcome: 'network_error', failCount: 1 }, HOUR, HOUR)).toBe(15 * MINUTE);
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
		expect(nextCheckAt({ outcome: 'network_error', failCount: 1 }, 1_000_000, () => 0)).toBe(1_000_000 + 12.75 * MINUTE);
	});
});

describe('notifyRetryAt', () => {
	const now = 1_000_000;
	const normal = now + 30 * MINUTE;
	const noJitter = () => 0.5;

	it('volta em 2, 4, 8, 16 e 32 min, sem passar da checagem normal', () => {
		const waits = [1, 2, 3, 4, 5].map((attempts) => notifyRetryAt(attempts, normal, now, noJitter) - now);
		expect(waits).toEqual([2 * MINUTE, 4 * MINUTE, 8 * MINUTE, 16 * MINUTE, 30 * MINUTE]);
	});

	it('depois da 5ª tentativa, fica na checagem normal', () => {
		expect(notifyRetryAt(6, normal, now, noJitter)).toBe(normal);
		expect(notifyRetryAt(20, now + 2 * HOUR, now, noJitter)).toBe(now + 2 * HOUR);
	});

	it('a espera rápida também varia', () => {
		expect(notifyRetryAt(1, normal, now, () => 0)).toBe(now + 1.7 * MINUTE);
	});

	it('espera pelo menos o que o Telegram pediu no limite de envio', () => {
		expect(notifyRetryAt(1, normal, now, noJitter, 5 * MINUTE)).toBe(now + 5 * MINUTE);
		expect(notifyRetryAt(1, normal, now, noJitter, 30 * 1000)).toBe(now + 2 * MINUTE);
		// Pedido maior que a checagem normal vence a checagem normal.
		expect(notifyRetryAt(6, normal, now, noJitter, HOUR)).toBe(now + HOUR);
	});
});

describe('jumpRecheckAt', () => {
	it('a segunda leitura de um salto vem entre 2 e 3 min depois', () => {
		const now = 1_800_000_000_000;
		expect(jumpRecheckAt(now, () => 0.5)).toBe(now + 2.5 * MINUTE);
		expect(jumpRecheckAt(now, () => 0) - now).toBeGreaterThanOrEqual(2 * MINUTE);
		expect(jumpRecheckAt(now, () => 0.999999) - now).toBeLessThanOrEqual(3 * MINUTE);
	});
});

describe('storeBlockedUntil', () => {
	const NOW = Date.UTC(2026, 11, 15, 12, 0);
	const noJitter = () => 0.5;

	it('a espera da loja dobra com a contagem de bloqueios, de 30 min até 2 h', () => {
		const waits = [1, 2, 3, 4, 5, 9].map((streak) => storeBlockedUntil(streak, NOW, noJitter) - NOW);
		expect(waits).toEqual([30 * MINUTE, HOUR, 2 * HOUR, 2 * HOUR, 2 * HOUR, 2 * HOUR]);
	});

	it('no módulo de 1 h, a primeira espera já é de 1 h', () => {
		expect(storeBlockedUntil(1, NOW, noJitter, HOUR) - NOW).toBe(HOUR);
	});

	it('o Retry-After vale quando pede mais que a espera, até o teto de 6 h', () => {
		expect(storeBlockedUntil(1, NOW, noJitter, undefined, 2 * HOUR) - NOW).toBe(2 * HOUR);
		expect(storeBlockedUntil(3, NOW, noJitter, undefined, 10 * MINUTE) - NOW).toBe(2 * HOUR);
		// A espera para em 2 h, mas um Retry-After maior ainda vale.
		expect(storeBlockedUntil(5, NOW, noJitter, undefined, 4 * HOUR) - NOW).toBe(4 * HOUR);
		expect(storeBlockedUntil(1, NOW, noJitter, undefined, 48 * HOUR) - NOW).toBe(6 * HOUR);
	});
});
