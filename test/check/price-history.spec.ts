import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { getPriceHistory } from '../../src/check/price-history';
import { NO_PRICE_HISTORY, insertSnapshot } from '../../src/db/snapshots';
import { changeSourceSize } from '../../src/db/sources';
import { NOW, seed } from '../db/helpers';

describe('getPriceHistory', () => {
	it('menor Pix e menor cartão, mesmo que a checagem mais recente não tenha Pix', async () => {
		const { source } = await seed(env.DB);
		const snap = (minutes: number, priceCents: number, pixPriceCents: number | null, listPriceCents: number | null) =>
			insertSnapshot(env.DB, {
				sourceId: source.id,
				checkedAt: NOW + minutes * 60_000,
				priceCents,
				pixPriceCents,
				listPriceCents,
				available: true,
				stock: 1,
				sizes: [],
			});
		await snap(0, 30000, 28500, 39990);
		await snap(10, 27000, 25650, 35990);
		// Esgotou inteiro: sem Pix e sem "De".
		await snap(20, 29000, null, null);

		expect(await getPriceHistory(env.DB, source, NOW + 60 * 60_000)).toMatchObject({ lowestPixCents: 25650, lowestCardCents: 27000 });
	});

	it('sem histórico, tudo null', async () => {
		const { source } = await seed(env.DB);
		expect(await getPriceHistory(env.DB, source, NOW)).toEqual(NO_PRICE_HISTORY);
	});

	it('o menor dos últimos 7 dias conta o preço que já valia no começo do período', async () => {
		const { source } = await seed(env.DB);
		const DAY = 24 * 60 * 60_000;
		const snap = (days: number, priceCents: number, pixPriceCents: number | null) =>
			insertSnapshot(env.DB, {
				sourceId: source.id,
				checkedAt: NOW + days * DAY,
				priceCents,
				pixPriceCents,
				listPriceCents: null,
				available: true,
				stock: 1,
				sizes: [],
			});
		await snap(0, 10000, 9500);
		await snap(1, 20000, 19000);
		await snap(5, 21000, null);
		const recent = async (days: number) => {
			const { recentPixCents, recentCardCents } = await getPriceHistory(env.DB, source, NOW + days * DAY);
			return [recentPixCents, recentCardCents];
		};

		// Com menos de 7 dias de registro, conta tudo.
		expect(await recent(6)).toEqual([9500, 10000]);
		// O período começa em 0,9 dia: ainda valia o preço do dia 0.
		expect(await recent(7.9)).toEqual([9500, 10000]);
		// Em 1 dia certo, já vale o preço novo.
		expect(await recent(8)).toEqual([19000, 20000]);
		// Só o último registro, que é o preço de todo o período.
		expect(await recent(30)).toEqual([null, 21000]);
	});

	describe('loja com preço por tamanho', () => {
		const DAY = 24 * 60 * 60_000;

		/** Um registro da época em que se vigiava o P: o preço gravado é o dele, e a grade tem o de cada um. */
		const snapP = (sourceId: number, days: number, p: number, gg: number) =>
			insertSnapshot(env.DB, {
				sourceId,
				checkedAt: NOW + days * DAY,
				priceCents: p,
				pixPriceCents: p - 500,
				listPriceCents: null,
				available: true,
				stock: 1,
				sizes: [
					{ label: 'P', available: true, stock: 1, priceCents: p, pixPriceCents: p - 500 },
					{ label: 'GG', available: true, stock: 1, priceCents: gg, pixPriceCents: gg - 500 },
				],
			});

		it('depois da troca de tamanho, o menor preço é o do tamanho novo, no total e nos últimos 7 dias', async () => {
			const { source } = await seed(env.DB);
			await snapP(source.id, 0, 10000, 20000);
			await snapP(source.id, 5, 12000, 24000);
			await snapP(source.id, 10, 15000, 30000);
			await changeSourceSize(env.DB, source, 'GG', NOW + 12 * DAY);

			const changed = { id: source.id, sizeLabel: 'GG' };
			expect(await getPriceHistory(env.DB, changed, NOW + 13 * DAY)).toEqual({
				lowestPixCents: 19500,
				lowestCardCents: 20000,
				// O período começa no dia 6, quando ainda valia o preço do dia 5.
				recentPixCents: 23500,
				recentCardCents: 24000,
			});
			// Menos de 7 dias de registro: conta tudo.
			expect(await getPriceHistory(env.DB, changed, NOW + 6 * DAY)).toMatchObject({ recentPixCents: 19500, recentCardCents: 20000 });
		});

		it('com dois tamanhos vigiados, vale o mais barato deles', async () => {
			const { source } = await seed(env.DB);
			await snapP(source.id, 0, 10000, 20000);
			expect(await getPriceHistory(env.DB, { id: source.id, sizeLabel: 'P|GG' }, NOW)).toMatchObject({ lowestCardCents: 10000 });
		});

		it('preço igual em todos os tamanhos: a troca não muda nada', async () => {
			const { source } = await seed(env.DB);
			const sizes = ['P', 'GG'].map((label) => ({ label, available: true, stock: 1 }));
			const prices = { priceCents: 10000, pixPriceCents: 9500, listPriceCents: null };
			await insertSnapshot(env.DB, { sourceId: source.id, checkedAt: NOW, ...prices, available: true, stock: 1, sizes });
			expect(await getPriceHistory(env.DB, { id: source.id, sizeLabel: 'GG' }, NOW)).toMatchObject({
				lowestPixCents: 9500,
				lowestCardCents: 10000,
			});
		});
	});
});
