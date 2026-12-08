import { describe, expect, it } from 'vitest';
import { pickSources } from '../../src/scheduler/select';

const due = (id: number, storeId: number) => ({ id, storeId });

describe('pickSources', () => {
	it('pega na ordem recebida, pulando loja repetida', () => {
		const candidates = [due(1, 10), due(2, 10), due(3, 20), due(4, 30), due(5, 20)];
		expect(pickSources(candidates, 3).map((s) => s.id)).toEqual([1, 3, 4]);
	});

	it('para no limite', () => {
		expect(pickSources([due(1, 10), due(2, 20), due(3, 30)], 2).map((s) => s.id)).toEqual([1, 2]);
	});

	it('com uma loja só, pega uma fonte', () => {
		expect(pickSources([due(1, 10), due(2, 10), due(3, 10)], 3).map((s) => s.id)).toEqual([1]);
	});

	it('sem candidatas, nada', () => {
		expect(pickSources([], 3)).toEqual([]);
	});

	it('pula as lojas ocupadas com a checagem da home', () => {
		const candidates = [due(1, 10), due(2, 20), due(3, 30)];
		expect(pickSources(candidates, 3, new Set([10, 30])).map((s) => s.id)).toEqual([2]);
	});

	it('na rodada de reabertura, pega várias fontes da mesma loja', () => {
		const reopening = (id: number, storeId: number) => ({ id, storeId, reopening: true });
		const candidates = [due(1, 10), reopening(2, 20), reopening(3, 20), due(4, 10), reopening(5, 20)];
		expect(pickSources(candidates, 4).map((s) => s.id)).toEqual([1, 2, 3, 5]);
	});
});
