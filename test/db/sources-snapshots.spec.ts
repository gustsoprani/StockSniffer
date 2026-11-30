import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { getLatestSnapshot, insertSnapshot } from '../../src/db/snapshots';
import { createSource, getSource, getSourceByUrl, listSourcesByProduct } from '../../src/db/sources';
import { NOW, seed } from './helpers';

describe('sources', () => {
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
		await expect(
			createSource(env.DB, { productId: product.id, storeId: store.id, url: source.url, sizeLabel: '44' }, NOW),
		).rejects.toThrow(/UNIQUE/);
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
