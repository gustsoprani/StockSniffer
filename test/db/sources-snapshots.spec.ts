import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { getLatestSnapshot, getPriceHistory, insertSnapshot } from '../../src/db/snapshots';
import { createSource, getSource, getSourceByUrl, listSourcesByProduct, saveCheckSuccess } from '../../src/db/sources';
import { NOW, seed } from './helpers';

describe('sources', () => {
	it('a foto vem da última checagem ok que trouxe uma', async () => {
		const { source } = await seed(env.DB);
		expect(source.imageUrl).toBeNull();
		const state = { priceCents: 100, pixPriceCents: null, listPriceCents: null, available: true, stock: 3 };
		await saveCheckSuccess(
			env.DB,
			source.id,
			{ state, nextCheckAt: NOW + 1, imageUrl: 'https://cdn.example/a.jpg', sizeMissingSince: null },
			NOW,
		);
		expect((await getSource(env.DB, source.id))?.imageUrl).toBe('https://cdn.example/a.jpg');
		// Página sem og:image nesta checagem: a foto anterior fica.
		await saveCheckSuccess(env.DB, source.id, { state, nextCheckAt: NOW + 2, sizeMissingSince: null }, NOW + 1);
		expect((await getSource(env.DB, source.id))?.imageUrl).toBe('https://cdn.example/a.jpg');
		await saveCheckSuccess(
			env.DB,
			source.id,
			{ state, nextCheckAt: NOW + 3, imageUrl: 'https://cdn.example/b.jpg', sizeMissingSince: null },
			NOW + 2,
		);
		expect((await getSource(env.DB, source.id))?.imageUrl).toBe('https://cdn.example/b.jpg');
	});

	it('cria com valores iniciais: checagem agora, sem falhas e sem estado', async () => {
		const { source, product, store } = await seed(env.DB);
		expect(source).toMatchObject({
			productId: product.id,
			storeId: store.id,
			sizeLabel: '42',
			active: true,
			nextCheckAt: NOW,
			lastCheckedAt: null,
			failCount: 0,
			lastOutcome: null,
			lastError: null,
			priceCents: null,
			available: null,
			suspectCount: 0,
			jumpSeenAt: null,
		});
		expect(await getSource(env.DB, source.id)).toEqual(source);
		expect(await getSourceByUrl(env.DB, source.url)).toEqual(source);
		expect(await listSourcesByProduct(env.DB, product.id)).toEqual([source]);
	});

	it('exige loja existente (chave estrangeira)', async () => {
		const { product } = await seed(env.DB);
		await expect(
			createSource(env.DB, { productId: product.id, storeId: 999, url: 'https://x.com/p', sizeLabel: 'M' }, NOW),
		).rejects.toThrow(/FOREIGN KEY/);
	});

	it('não aceita a mesma URL duas vezes', async () => {
		const { source, product, store } = await seed(env.DB);
		await expect(createSource(env.DB, { productId: product.id, storeId: store.id, url: source.url, sizeLabel: '44' }, NOW)).rejects.toThrow(
			/UNIQUE/,
		);
	});

	it('lê last_outcome e last_error (JSON) gravados', async () => {
		const { source } = await seed(env.DB);
		const lastError = { message: 'página desconhecida', status: 200, finalUrl: 'https://loja-exemplo.com.br/', title: 'Em breve' };
		await env.DB.prepare(`UPDATE sources SET last_outcome = 'unknown_page', last_error = ?, fail_count = 2 WHERE id = ?`)
			.bind(JSON.stringify(lastError), source.id)
			.run();
		const lida = await getSource(env.DB, source.id);
		expect(lida?.lastOutcome).toBe('unknown_page');
		expect(lida?.lastError).toEqual(lastError);
		expect(lida?.failCount).toBe(2);
	});

	it('falha alto se o banco tiver um resultado desconhecido', async () => {
		const { source } = await seed(env.DB);
		await env.DB.prepare(`UPDATE sources SET last_outcome = 'banana' WHERE id = ?`).bind(source.id).run();
		await expect(getSource(env.DB, source.id)).rejects.toThrow(/banana/);
	});
});

describe('snapshots', () => {
	it('grava e devolve o mais recente, com os tamanhos', async () => {
		const { source } = await seed(env.DB);
		const base = { sourceId: source.id, pixPriceCents: 28254, listPriceCents: 34990 };
		await insertSnapshot(env.DB, {
			...base,
			checkedAt: NOW,
			priceCents: 29741,
			available: true,
			stock: 2,
			sizes: [{ label: '42', available: true, stock: 2, variantId: '3610905' }],
		});
		const segundo = await insertSnapshot(env.DB, {
			...base,
			checkedAt: NOW + 60_000,
			priceCents: 27000,
			available: false,
			stock: 0,
			sizes: [{ label: '42', available: false }],
		});
		expect(await getLatestSnapshot(env.DB, source.id)).toEqual(segundo);
		expect(segundo.sizes).toEqual([{ label: '42', available: false }]);
	});

	it('devolve null sem histórico', async () => {
		const { source } = await seed(env.DB);
		expect(await getLatestSnapshot(env.DB, source.id)).toBeNull();
	});

	it('apagar o produto apaga as fontes e o histórico', async () => {
		const { source, product } = await seed(env.DB);
		await insertSnapshot(env.DB, {
			sourceId: source.id,
			checkedAt: NOW,
			priceCents: 100,
			pixPriceCents: null,
			listPriceCents: null,
			available: true,
			stock: null,
			sizes: [],
		});
		await env.DB.prepare('DELETE FROM products WHERE id = ?').bind(product.id).run();
		expect(await getSource(env.DB, source.id)).toBeNull();
		expect(await getLatestSnapshot(env.DB, source.id)).toBeNull();
	});
});

describe('getPriceHistory', () => {
	it('menor Pix, menor cartão e o último "De" visto, mesmo que a checagem mais recente não tenha', async () => {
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
		await snap(10, 27000, 25650, 34990);
		// Esgotou inteiro: sem Pix e sem "De".
		await snap(20, 29000, null, null);

		expect(await getPriceHistory(env.DB, source.id)).toEqual({ lowestPixCents: 25650, lowestCardCents: 27000, lastListPriceCents: 34990 });
	});

	it('sem histórico, tudo null', async () => {
		const { source } = await seed(env.DB);
		expect(await getPriceHistory(env.DB, source.id)).toEqual({ lowestPixCents: null, lowestCardCents: null, lastListPriceCents: null });
	});
});
