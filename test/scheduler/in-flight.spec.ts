import { describe, expect, it, vi } from 'vitest';
import { InFlight } from '../../src/scheduler/in-flight';

describe('InFlight', () => {
	it('quem pede o mesmo id durante o trabalho recebe o resultado dele; outro id começa outro', async () => {
		const inFlight = new InFlight<string>();
		const { promise, resolve } = Promise.withResolvers<string>();
		const start = vi.fn(() => promise);
		const first = inFlight.run(1, start);
		const second = inFlight.run(1, start);
		const other = inFlight.run(2, async () => 'outro');
		expect(inFlight.has(1)).toBe(true);
		resolve('pronto');
		expect(await Promise.all([first, second, other])).toEqual(['pronto', 'pronto', 'outro']);
		expect(start).toHaveBeenCalledOnce();
		expect(inFlight.has(1)).toBe(false);
	});

	it('o erro vai para todos que esperavam, e o próximo pedido começa de novo', async () => {
		const inFlight = new InFlight<string>();
		const fail = async () => {
			throw new Error('bug no módulo');
		};
		const results = await Promise.allSettled([inFlight.run(1, fail), inFlight.run(1, fail)]);
		expect(results.map((r) => r.status)).toEqual(['rejected', 'rejected']);
		expect(await inFlight.run(1, async () => 'agora foi')).toBe('agora foi');
	});

	it('settled espera o trabalho em andamento, sem repassar o erro dele, e volta na hora se não há nenhum', async () => {
		const inFlight = new InFlight<string>();
		await inFlight.settled(1);
		const { promise, reject } = Promise.withResolvers<string>();
		const work = inFlight.run(1, () => promise);
		const done = vi.fn();
		const waiting = inFlight.settled(1).then(done);
		await Promise.resolve();
		expect(done).not.toHaveBeenCalled();
		reject(new Error('a loja caiu'));
		await expect(work).rejects.toThrow('a loja caiu');
		await waiting;
		expect(done).toHaveBeenCalledOnce();
	});
});
