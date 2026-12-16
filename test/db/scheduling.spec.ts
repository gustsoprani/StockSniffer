import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { createProduct } from '../../src/db/products';
import { createSource, getSource, listDueSources, reserveSources } from '../../src/db/sources';
import { blockStore, createStore } from '../../src/db/stores';
import { NOW, seed } from './helpers';

const MINUTE = 60 * 1000;

/** Mais uma fonte do mesmo produto, na loja indicada, vencendo em `nextCheckAt`. */
async function addSource(productId: number, storeId: number, slug: string, nextCheckAt: number) {
	return createSource(env.DB, { productId, storeId, url: `https://loja.com.br/p/${slug}`, sizeLabel: 'M', nextCheckAt }, NOW);
}

describe('listDueSources', () => {
	it('lista as vencidas da mais atrasada para a menos, com a loja', async () => {
		const { store, product, source } = await seed(env.DB);
		const atrasada = await addSource(product.id, store.id, 'atrasada', NOW - 10 * MINUTE);
		await addSource(product.id, store.id, 'futura', NOW + MINUTE);

		expect(await listDueSources(env.DB, NOW, 10)).toEqual([
			{ id: atrasada.id, storeId: store.id, nextCheckAt: NOW - 10 * MINUTE, reopening: false },
			{ id: source.id, storeId: store.id, nextCheckAt: NOW, reopening: false },
		]);
	});

	it('respeita o limite', async () => {
		const { store, product } = await seed(env.DB);
		await addSource(product.id, store.id, 'outra', NOW - MINUTE);
		expect(await listDueSources(env.DB, NOW, 1)).toHaveLength(1);
	});

	it('ignora fonte pausada, produto pausado e loja fechada', async () => {
		const { store, product, source } = await seed(env.DB);
		await env.DB.prepare('UPDATE sources SET active = 0 WHERE id = ?').bind(source.id).run();

		const pausado = await createProduct(env.DB, { name: 'Pausado', desiredSize: 'M' }, NOW);
		await env.DB.prepare('UPDATE products SET active = 0 WHERE id = ?').bind(pausado.id).run();
		await addSource(pausado.id, store.id, 'de-produto-pausado', NOW);

		const fechada = await createStore(env.DB, { domain: 'fechada.com.br', adapterId: 'uoou', name: 'Fechada' }, NOW);
		await env.DB.prepare("UPDATE stores SET status = 'closed' WHERE id = ?").bind(fechada.id).run();
		await addSource(product.id, fechada.id, 'de-loja-fechada', NOW);

		const valida = await addSource(product.id, store.id, 'valida', NOW);
		expect((await listDueSources(env.DB, NOW, 10)).map((s) => s.id)).toEqual([valida.id]);
	});

	it('loja bloqueando o robô fica de fora até o fim da espera', async () => {
		const { store, source } = await seed(env.DB);
		await blockStore(env.DB, store.id, { streak: 1, until: NOW + 30 * MINUTE });
		expect(await listDueSources(env.DB, NOW, 10)).toEqual([]);
		expect((await listDueSources(env.DB, NOW + 30 * MINUTE, 10)).map((s) => s.id)).toEqual([source.id]);
	});

	it('no empate, a fonte com o tamanho esgotado vem antes', async () => {
		const { store, product, source } = await seed(env.DB);
		const esgotada = await addSource(product.id, store.id, 'esgotada', NOW);
		await env.DB.prepare('UPDATE sources SET available = ? WHERE id = ?').bind(1, source.id).run();
		await env.DB.prepare('UPDATE sources SET available = ? WHERE id = ?').bind(0, esgotada.id).run();
		const nunca = await addSource(product.id, store.id, 'nunca-checada', NOW);

		expect((await listDueSources(env.DB, NOW, 10)).map((s) => s.id)).toEqual([esgotada.id, source.id, nunca.id]);
	});

	it('marca a rodada de reabertura: loja reaberta e fonte ainda não checada depois disso', async () => {
		const { store, product, source } = await seed(env.DB);
		const reabertura = NOW + 60 * MINUTE;
		await env.DB.prepare('UPDATE stores SET status_since = ? WHERE id = ?').bind(reabertura, store.id).run();
		await env.DB.prepare('UPDATE sources SET last_checked_at = ? WHERE id = ?').bind(NOW, source.id).run();
		const depois = await addSource(product.id, store.id, 'ja-checada', NOW);
		await env.DB.prepare('UPDATE sources SET last_checked_at = ? WHERE id = ?')
			.bind(reabertura + MINUTE, depois.id)
			.run();

		const due = await listDueSources(env.DB, reabertura + 2 * MINUTE, 10);
		expect(due.map((s) => [s.id, s.reopening])).toEqual([
			[source.id, true],
			[depois.id, false],
		]);
	});

	it('loja que nunca fechou não tem rodada de reabertura, nem com fonte nunca checada', async () => {
		await seed(env.DB);
		expect((await listDueSources(env.DB, NOW, 10)).map((s) => s.reopening)).toEqual([false]);
	});
});

describe('reserveSources', () => {
	it('adia as fontes e devolve os ids reservados', async () => {
		const { store, product, source } = await seed(env.DB);
		const outra = await addSource(product.id, store.id, 'outra', NOW - MINUTE);

		const reserved = await reserveSources(env.DB, [source.id, outra.id], NOW, NOW + 5 * MINUTE);
		expect(reserved.sort((a, b) => a - b)).toEqual([source.id, outra.id].sort((a, b) => a - b));
		expect((await getSource(env.DB, source.id))?.nextCheckAt).toBe(NOW + 5 * MINUTE);
		expect((await getSource(env.DB, outra.id))?.nextCheckAt).toBe(NOW + 5 * MINUTE);
	});

	it('uma segunda execução não pega a fonte já reservada', async () => {
		const { source } = await seed(env.DB);
		expect(await reserveSources(env.DB, [source.id], NOW, NOW + 5 * MINUTE)).toEqual([source.id]);
		expect(await reserveSources(env.DB, [source.id], NOW, NOW + 5 * MINUTE)).toEqual([]);
	});

	it('não reserva fonte que ainda não venceu nem fonte pausada', async () => {
		const { store, product, source } = await seed(env.DB);
		const futura = await addSource(product.id, store.id, 'futura', NOW + MINUTE);
		await env.DB.prepare('UPDATE sources SET active = 0 WHERE id = ?').bind(source.id).run();
		expect(await reserveSources(env.DB, [source.id, futura.id], NOW, NOW + 5 * MINUTE)).toEqual([]);
	});

	it('lista vazia não vai ao banco', async () => {
		expect(await reserveSources(env.DB, [], NOW, NOW + 5 * MINUTE)).toEqual([]);
	});
});
