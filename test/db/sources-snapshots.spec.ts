import { env } from 'cloudflare:workers';
import { describe, expect, it, vi } from 'vitest';
import { getLatestSnapshot, insertSnapshot } from '../../src/db/snapshots';
import { getSource, saveCheckSuccess } from '../../src/db/sources';
import { NOW, createSource, getSourceByUrl, seed } from './helpers';

describe('sources', () => {
	it('a foto vem da última checagem ok que trouxe uma', async () => {
		const { source } = await seed(env.DB);
		expect(source.imageUrl).toBeNull();
		const state = { priceCents: 100, pixPriceCents: null, listPriceCents: null, available: true, stock: 3 };
		await saveCheckSuccess(
			env.DB,
			source.id,
			{
				state,
				nextCheckAt: NOW + 1,
				photo: { url: 'https://cdn.example/a.jpg', pageUrl: 'https://cdn.example/a.webp' },
				sizeMissingSince: null,
			},
			NOW,
		);
		const first = { imageUrl: 'https://cdn.example/a.jpg', imagePageUrl: 'https://cdn.example/a.webp' };
		expect(await getSource(env.DB, source.id)).toMatchObject(first);
		// Página sem og:image nesta checagem: a foto anterior fica.
		await saveCheckSuccess(env.DB, source.id, { state, nextCheckAt: NOW + 2, sizeMissingSince: null }, NOW + 1);
		expect(await getSource(env.DB, source.id)).toMatchObject(first);
		await saveCheckSuccess(
			env.DB,
			source.id,
			{ state, nextCheckAt: NOW + 3, photo: { url: 'https://cdn.example/b.jpg', pageUrl: null }, sizeMissingSince: null },
			NOW + 2,
		);
		// A foto nova já serve: a da página anterior não fica para trás.
		expect(await getSource(env.DB, source.id)).toMatchObject({ imageUrl: 'https://cdn.example/b.jpg', imagePageUrl: null });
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
			jumpSeenValue: null,
		});
		expect(await getSource(env.DB, source.id)).toEqual(source);
		expect(await getSourceByUrl(env.DB, source.url)).toEqual(source);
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
		const reread = await getSource(env.DB, source.id);
		expect(reread?.lastOutcome).toBe('unknown_page');
		expect(reread?.lastError).toEqual(lastError);
		expect(reread?.failCount).toBe(2);
	});

	it('resultado desconhecido vale como ausente, com o erro no log: uma versão antiga lê o banco da nova sem parar', async () => {
		const error = vi.spyOn(console, 'error').mockImplementation(() => {});
		const { source } = await seed(env.DB);
		await env.DB.prepare(`UPDATE sources SET last_outcome = 'banana' WHERE id = ?`).bind(source.id).run();
		expect((await getSource(env.DB, source.id))?.lastOutcome).toBeNull();
		expect(error).toHaveBeenCalledExactlyOnceWith({
			message: 'valor desconhecido no banco',
			column: 'sources.last_outcome',
			value: 'banana',
		});
		error.mockRestore();
	});
});

describe('snapshots', () => {
	it('grava e devolve o mais recente, com os tamanhos', async () => {
		const { source } = await seed(env.DB);
		const base = { sourceId: source.id, pixPriceCents: 19000, listPriceCents: 23530 };
		await insertSnapshot(env.DB, {
			...base,
			checkedAt: NOW,
			priceCents: 20000,
			available: true,
			stock: 2,
			sizes: [{ label: '42', available: true, stock: 2, variantId: '9000005' }],
		});
		const second = await insertSnapshot(env.DB, {
			...base,
			checkedAt: NOW + 60_000,
			priceCents: 18800,
			available: false,
			stock: 0,
			sizes: [{ label: '42', available: false }],
		});
		expect(await getLatestSnapshot(env.DB, source.id)).toEqual(second);
		expect(second.sizes).toEqual([{ label: '42', available: false }]);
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
