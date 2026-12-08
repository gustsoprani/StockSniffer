import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { checkSource } from '../../src/check/check-source';
import { getLatestSnapshot } from '../../src/db/snapshots';
import { createSource, getSource } from '../../src/db/sources';
import { getStore } from '../../src/db/stores';
import { FetchError, type PageFetcher } from '../../src/fetcher';
import type { FetchedPage } from '../../src/stores/types';
import { NOW, seed } from '../db/helpers';
import categoria from '../fixtures/uoou-categoria.html?raw';
import parcial from '../fixtures/uoou-produto-parcial.html?raw';

const HOUR = 60 * 60 * 1000;

/** Buscador falso: devolve a página de produto da fixture, com o que for trocado. */
function fakeFetcher(overrides: Partial<FetchedPage> = {}): PageFetcher {
	return async (url) => ({ requestedUrl: url, finalUrl: url, status: 200, headers: new Headers(), html: parcial, ...overrides });
}

function failingFetcher(error: Error): PageFetcher {
	return async () => {
		throw error;
	};
}

async function countSnapshots(sourceId: number): Promise<number> {
	const row = await env.DB.prepare('SELECT COUNT(*) AS n FROM snapshots WHERE source_id = ?').bind(sourceId).first<{ n: number }>();
	return row?.n ?? 0;
}

describe('checkSource: ok', () => {
	it('grava o estado da fonte e o primeiro snapshot', async () => {
		const { source } = await seed(env.DB);
		const report = await checkSource(env.DB, source.id, NOW, fakeFetcher());

		expect(report).toEqual({
			sourceId: source.id,
			outcome: 'ok',
			title: 'CALÇA DE TESTE ESCURA',
			state: { priceCents: 29741, pixPriceCents: 28254, listPriceCents: 34990, available: true, stock: 2 },
			snapshotRecorded: true,
		});
		expect(await getSource(env.DB, source.id)).toMatchObject({
			lastCheckedAt: NOW,
			lastOutcome: 'ok',
			lastError: null,
			failCount: 0,
			priceCents: 29741,
			pixPriceCents: 28254,
			listPriceCents: 34990,
			available: true,
			stock: 2,
		});
		const snapshot = await getLatestSnapshot(env.DB, source.id);
		expect(snapshot).toMatchObject({ checkedAt: NOW, priceCents: 29741, available: true, stock: 2 });
		expect(snapshot?.sizes).toHaveLength(10);
	});

	it('não grava outro snapshot sem mudança; grava quando o preço muda e depois de 24 h', async () => {
		const { source } = await seed(env.DB);
		await checkSource(env.DB, source.id, NOW, fakeFetcher());

		const igual = await checkSource(env.DB, source.id, NOW + HOUR, fakeFetcher());
		expect(igual.snapshotRecorded).toBe(false);
		expect(await countSnapshots(source.id)).toBe(1);
		expect((await getSource(env.DB, source.id))?.lastCheckedAt).toBe(NOW + HOUR);

		const maisBarato = fakeFetcher({ html: parcial.replaceAll('"price":29741', '"price":27990') });
		expect((await checkSource(env.DB, source.id, NOW + 2 * HOUR, maisBarato)).snapshotRecorded).toBe(true);
		expect(await countSnapshots(source.id)).toBe(2);

		expect((await checkSource(env.DB, source.id, NOW + 26 * HOUR, maisBarato)).snapshotRecorded).toBe(true);
		expect(await countSnapshots(source.id)).toBe(3);
	});

	it('tamanho que não está na página: esgotado, sem estoque conhecido', async () => {
		const { store, product } = await seed(env.DB);
		const gg = await createSource(
			env.DB,
			{ productId: product.id, storeId: store.id, url: 'https://www.loja-exemplo.com.br/produto/outra', sizeLabel: 'GG' },
			NOW,
		);
		const report = await checkSource(env.DB, gg.id, NOW, fakeFetcher());
		expect(report.state).toMatchObject({ available: false, stock: null });
	});
});

describe('checkSource: falhas', () => {
	it('soma no fail_count, grava o erro e mantém o último estado conhecido', async () => {
		const { source } = await seed(env.DB);
		await checkSource(env.DB, source.id, NOW, fakeFetcher());

		const quebrado = fakeFetcher({ html: parcial.replace('id="product-variants"', 'id="outro"') });
		const report = await checkSource(env.DB, source.id, NOW + HOUR, quebrado);
		expect(report.outcome).toBe('module_broken');
		expect(report.snapshotRecorded).toBe(false);
		await checkSource(env.DB, source.id, NOW + 2 * HOUR, quebrado);

		const saved = await getSource(env.DB, source.id);
		expect(saved).toMatchObject({ failCount: 2, lastOutcome: 'module_broken', lastCheckedAt: NOW + 2 * HOUR, priceCents: 29741, stock: 2 });
		expect(saved?.lastError?.message).toMatch(/^estoque:/);
		expect(await countSnapshots(source.id)).toBe(1);
	});

	it('página desconhecida grava status, URL final e título', async () => {
		const { source } = await seed(env.DB);
		await checkSource(env.DB, source.id, NOW, fakeFetcher({ html: categoria }));
		expect((await getSource(env.DB, source.id))?.lastError).toEqual({
			message: 'página sem marcadores de produto',
			status: 200,
			finalUrl: source.url,
			title: 'CALÇAS Loja Uoou',
		});
	});

	it('erro de busca vira network_error', async () => {
		const { source } = await seed(env.DB);
		const report = await checkSource(env.DB, source.id, NOW, failingFetcher(new FetchError('timeout', 'sem resposta em 15000 ms')));
		expect(report).toMatchObject({ outcome: 'network_error', error: { message: 'sem resposta em 15000 ms' } });
		expect((await getSource(env.DB, source.id))?.failCount).toBe(1);
	});

	it('erro que não é de busca é bug: sobe sem gravar nada', async () => {
		const { source } = await seed(env.DB);
		await expect(checkSource(env.DB, source.id, NOW, failingFetcher(new Error('bug')))).rejects.toThrow('bug');
		expect((await getSource(env.DB, source.id))?.lastCheckedAt).toBeNull();
	});

	it('ok depois de falhas zera o fail_count e limpa o erro', async () => {
		const { source } = await seed(env.DB);
		await checkSource(env.DB, source.id, NOW, fakeFetcher({ status: 503 }));
		await checkSource(env.DB, source.id, NOW + HOUR, fakeFetcher());
		expect(await getSource(env.DB, source.id)).toMatchObject({ failCount: 0, lastError: null, lastOutcome: 'ok' });
	});

	it('fonte inexistente é erro', async () => {
		await expect(checkSource(env.DB, 999, NOW, fakeFetcher())).rejects.toThrow('fonte 999 não existe');
	});
});

describe('checkSource: suspeita de loja fechada', () => {
	const fechada = fakeFetcher({ finalUrl: 'https://www.loja-exemplo.com.br/senha', html: '<title>Acesso restrito</title>' });

	it('não conta como falha e marca a conferência da loja para agora', async () => {
		const { source, store } = await seed(env.DB);
		const report = await checkSource(env.DB, source.id, NOW, fechada);

		expect(report.outcome).toBe('store_closed');
		expect(await getSource(env.DB, source.id)).toMatchObject({ failCount: 0, lastOutcome: 'store_closed', lastCheckedAt: NOW });
		expect((await getStore(env.DB, store.id))?.nextCheckAt).toBe(NOW);
	});

	it('não adia uma conferência já marcada para antes', async () => {
		const { source, store } = await seed(env.DB);
		await checkSource(env.DB, source.id, NOW, fechada);
		await checkSource(env.DB, source.id, NOW + HOUR, fechada);
		expect((await getStore(env.DB, store.id))?.nextCheckAt).toBe(NOW);
	});

	it('não mexe numa loja que já está fechada', async () => {
		const { source, store } = await seed(env.DB);
		await env.DB.prepare("UPDATE stores SET status = 'closed' WHERE id = ?").bind(store.id).run();
		await checkSource(env.DB, source.id, NOW, fechada);
		expect((await getStore(env.DB, store.id))?.nextCheckAt).toBeNull();
	});
});
