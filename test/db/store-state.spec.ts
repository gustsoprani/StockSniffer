import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { setProductActive } from '../../src/db/products';
import { getSource, listWatchedSources, markSuspectsUnknown } from '../../src/db/sources';
import {
	blockStore,
	clearStoreBlock,
	closeStore,
	confirmStoreOpen,
	getStore,
	listDueStores,
	reopenStore,
	reserveStores,
} from '../../src/db/stores';
import { NOW, createProduct, createSource, createStore, seed } from './helpers';

const MINUTE = 60 * 1000;
const HOME = { finalUrl: 'https://loja-exemplo.com.br/', title: 'Loja Exemplo', linkCount: 40 };

/** Loja com uma fonte ativa (de produto ativo) e a home vencendo em `nextCheckAt`. */
async function storeDueAt(domain: string, nextCheckAt: number | null) {
	const store = await createStore(env.DB, { domain, adapterId: 'uoou', name: domain }, NOW);
	await env.DB.prepare('UPDATE stores SET next_check_at = ? WHERE id = ?').bind(nextCheckAt, store.id).run();
	const product = await createProduct(env.DB, { name: `Peça ${domain}`, desiredSize: '42' }, NOW);
	await createSource(env.DB, { productId: product.id, storeId: store.id, url: `https://${domain}/p`, sizeLabel: '42' }, NOW);
	return store.id;
}

describe('listDueStores e reserveStores', () => {
	it('lista as lojas com a home vencida, da mais atrasada para a menos, até o limite', async () => {
		const recentStore = await storeDueAt('a.com.br', NOW);
		const overdueStore = await storeDueAt('b.com.br', NOW - 10 * MINUTE);
		const middleStore = await storeDueAt('c.com.br', NOW - 5 * MINUTE);
		await storeDueAt('futura.com.br', NOW + MINUTE);
		await storeDueAt('sem-checagem.com.br', null);

		expect(await listDueStores(env.DB, NOW, 10)).toEqual([overdueStore, middleStore, recentStore]);
		expect(await listDueStores(env.DB, NOW, 1)).toEqual([overdueStore]);
	});

	it('loja sem fonte ativa de produto ativo fica de fora', async () => {
		const activeStore = await storeDueAt('a.com.br', NOW);
		const noSource = await createStore(env.DB, { domain: 'b.com.br', adapterId: 'uoou', name: 'b' }, NOW);
		await env.DB.prepare('UPDATE stores SET next_check_at = ? WHERE id = ?').bind(NOW, noSource.id).run();
		const pausedSourceStore = await storeDueAt('c.com.br', NOW);
		await env.DB.prepare('UPDATE sources SET active = 0 WHERE store_id = ?').bind(pausedSourceStore).run();
		const pausedProductStore = await storeDueAt('d.com.br', NOW);
		const { results } = await env.DB.prepare('SELECT product_id FROM sources WHERE store_id = ?')
			.bind(pausedProductStore)
			.all<{ product_id: number }>();
		await setProductActive(env.DB, results[0].product_id, false, NOW);

		expect(await listDueStores(env.DB, NOW, 10)).toEqual([activeStore]);
	});

	it('loja bloqueando o robô espera o fim do bloqueio', async () => {
		const blockedStore = await storeDueAt('a.com.br', NOW - MINUTE);
		await blockStore(env.DB, blockedStore, { streak: 1, until: NOW + 30 * MINUTE });
		expect(await listDueStores(env.DB, NOW, 10)).toEqual([]);
		expect(await listDueStores(env.DB, NOW + 30 * MINUTE, 10)).toEqual([blockedStore]);
	});

	it('a reserva adia a home e uma segunda execução não pega a mesma loja', async () => {
		const id = await storeDueAt('a.com.br', NOW);
		const until = NOW + 5 * MINUTE;
		expect(await reserveStores(env.DB, [id], NOW, until)).toEqual([id]);
		expect((await getStore(env.DB, id))?.nextCheckAt).toBe(until);
		expect(await reserveStores(env.DB, [id], NOW, until)).toEqual([]);
		expect(await reserveStores(env.DB, [], NOW, until)).toEqual([]);
	});
});

describe('closeStore e reopenStore', () => {
	it('não fecha a loja já fechada nem reabre a já aberta', async () => {
		const { store, source } = await seed(env.DB);
		expect(await reopenStore(env.DB, store.id, HOME, NOW)).toBe(false);

		const closure = { closedUrl: 'https://loja-exemplo.com.br/senha', nextCheckAt: NOW + 15 * MINUTE };
		expect(await closeStore(env.DB, store.id, closure, NOW)).toBe(true);
		expect(await closeStore(env.DB, store.id, { ...closure, nextCheckAt: NOW + 30 * MINUTE }, NOW + MINUTE)).toBe(false);
		expect(await getStore(env.DB, store.id)).toMatchObject({ statusSince: NOW, nextCheckAt: NOW + 15 * MINUTE });

		// Reabertura que não aconteceu não mexe nas fontes.
		await env.DB.prepare('UPDATE sources SET next_check_at = ? WHERE id = ?')
			.bind(NOW + 60 * MINUTE, source.id)
			.run();
		expect(await reopenStore(env.DB, store.id, HOME, NOW + 2 * MINUTE)).toBe(true);
		expect(await reopenStore(env.DB, store.id, HOME, NOW + 3 * MINUTE)).toBe(false);
		expect((await getSource(env.DB, source.id))?.nextCheckAt).toBe(NOW + 2 * MINUTE);
	});
});

describe('referência da home', () => {
	const REFERENCE = { homeFinalUrl: HOME.finalUrl, homeTitle: HOME.title, homeLinkCount: HOME.linkCount, homeCheckedAt: NOW };

	it('sem home para guardar, a referência anterior fica, na confirmação e na reabertura', async () => {
		const { store } = await seed(env.DB);
		await env.DB.prepare('UPDATE stores SET next_check_at = ? WHERE id = ?').bind(NOW, store.id).run();
		await confirmStoreOpen(env.DB, store.id, HOME, NOW);
		expect(await getStore(env.DB, store.id)).toMatchObject({ ...REFERENCE, nextCheckAt: null });

		await confirmStoreOpen(env.DB, store.id, null, NOW + MINUTE);
		expect(await getStore(env.DB, store.id)).toMatchObject({ ...REFERENCE, lastCheckedAt: NOW + MINUTE });

		await closeStore(env.DB, store.id, { closedUrl: HOME.finalUrl, nextCheckAt: NOW }, NOW + 2 * MINUTE);
		expect(await reopenStore(env.DB, store.id, null, NOW + 3 * MINUTE)).toBe(true);
		expect(await getStore(env.DB, store.id)).toMatchObject({ ...REFERENCE, status: 'open', nextCheckAt: null });
	});

	it('a home nova troca a referência inteira, mesmo sem título', async () => {
		const { store } = await seed(env.DB);
		await confirmStoreOpen(env.DB, store.id, HOME, NOW);
		await confirmStoreOpen(env.DB, store.id, { ...HOME, title: null, linkCount: 20 }, NOW + MINUTE);
		expect(await getStore(env.DB, store.id)).toMatchObject({ homeTitle: null, homeLinkCount: 20, homeCheckedAt: NOW + MINUTE });
	});
});

describe('listWatchedSources e markSuspectsUnknown', () => {
	it('só a fonte que ainda está em store_closed muda', async () => {
		const { store, source } = await seed(env.DB);
		await env.DB.prepare("UPDATE sources SET last_outcome = 'store_closed', fail_count = 1 WHERE id = ?").bind(source.id).run();
		expect(await listWatchedSources(env.DB, store.id)).toMatchObject([{ id: source.id, lastOutcome: 'store_closed', failCount: 1 }]);

		// Entre a leitura e a gravação, outra checagem achou o produto.
		await env.DB.prepare("UPDATE sources SET last_outcome = 'ok', fail_count = 0 WHERE id = ?").bind(source.id).run();
		await markSuspectsUnknown(env.DB, [{ id: source.id, failCount: 2, nextCheckAt: NOW + 30 * MINUTE }]);
		expect(await getSource(env.DB, source.id)).toMatchObject({ lastOutcome: 'ok', failCount: 0 });
	});

	it('ignora a fonte pausada, a de produto pausado e a de outra loja', async () => {
		const { store, product, source } = await seed(env.DB);
		await storeDueAt('outra.com.br', null);
		expect((await listWatchedSources(env.DB, store.id)).map((s) => s.id)).toEqual([source.id]);

		await env.DB.prepare('UPDATE sources SET active = 0 WHERE id = ?').bind(source.id).run();
		expect(await listWatchedSources(env.DB, store.id)).toEqual([]);

		await env.DB.prepare('UPDATE sources SET active = 1 WHERE id = ?').bind(source.id).run();
		await setProductActive(env.DB, product.id, false, NOW);
		expect(await listWatchedSources(env.DB, store.id)).toEqual([]);
	});
});

describe('blockStore e clearStoreBlock', () => {
	it('grava a contagem e o fim da espera; a liberação zera e só grava se havia bloqueio', async () => {
		const { store } = await seed(env.DB);
		expect(store).toMatchObject({ blockStreak: 0, blockedUntil: null });
		expect(await clearStoreBlock(env.DB, store.id)).toBe(false);

		await blockStore(env.DB, store.id, { streak: 2, until: NOW + 60 * MINUTE });
		expect(await getStore(env.DB, store.id)).toMatchObject({ blockStreak: 2, blockedUntil: NOW + 60 * MINUTE });

		expect(await clearStoreBlock(env.DB, store.id)).toBe(true);
		expect(await getStore(env.DB, store.id)).toMatchObject({ blockStreak: 0, blockedUntil: null });
	});
});
