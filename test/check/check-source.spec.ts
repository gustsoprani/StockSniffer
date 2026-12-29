import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { type CheckDeps, checkSource } from '../../src/check/check-source';
import { getLatestSnapshot } from '../../src/db/snapshots';
import { changeSourceSize, getSource } from '../../src/db/sources';
import { getStore } from '../../src/db/stores';
import { FetchError, type PageFetcher } from '../../src/fetcher';
import type { FetchedPage } from '../../src/stores/types';
import { uoou } from '../../src/stores/uoou';
import { NOW, createSource, seed } from '../db/helpers';
import category from '../fixtures/uoou-categoria.html?raw';
import nuvemshopUntracked from '../fixtures/nuvemshop-sem-controle.html?raw';
import partial from '../fixtures/uoou-produto-parcial.html?raw';

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

/** Buscador falso: devolve a página de produto da fixture, com o que for trocado. */
function fakeFetcher(overrides: Partial<FetchedPage> = {}): PageFetcher {
	return async (url) => ({ requestedUrl: url, finalUrl: url, status: 200, headers: new Headers(), html: partial, ...overrides });
}

function failingFetcher(error: Error): PageFetcher {
	return async () => {
		throw error;
	};
}

/** Sorteio no meio do intervalo: sem variação, a próxima checagem cai no intervalo exato. */
function deps(fetcher: PageFetcher): CheckDeps {
	return { fetcher, random: () => 0.5 };
}

async function countSnapshots(sourceId: number): Promise<number> {
	const row = await env.DB.prepare('SELECT COUNT(*) AS n FROM snapshots WHERE source_id = ?').bind(sourceId).first<{ n: number }>();
	return row?.n ?? 0;
}

describe('checkSource: ok', () => {
	it('grava o estado da fonte, o primeiro snapshot e a próxima checagem', async () => {
		const { source } = await seed(env.DB);
		const report = await checkSource(env.DB, source.id, NOW, deps(fakeFetcher()));

		// Meu tamanho (42) com 2 unidades: intervalo curto de estoque baixo.
		expect(report).toEqual({
			sourceId: source.id,
			outcome: 'ok',
			title: 'PRODUTO DE TESTE',
			state: { priceCents: 20000, pixPriceCents: 19000, listPriceCents: 23530, available: true, stock: 2 },
			snapshotRecorded: true,
			nextCheckAt: NOW + 10 * MINUTE,
		});
		expect(await getSource(env.DB, source.id)).toMatchObject({
			lastCheckedAt: NOW,
			nextCheckAt: NOW + 10 * MINUTE,
			lastOutcome: 'ok',
			lastError: null,
			failCount: 0,
			priceCents: 20000,
			pixPriceCents: 19000,
			listPriceCents: 23530,
			available: true,
			stock: 2,
		});
		const snapshot = await getLatestSnapshot(env.DB, source.id);
		expect(snapshot).toMatchObject({ checkedAt: NOW, priceCents: 20000, available: true, stock: 2 });
		expect(snapshot?.sizes).toHaveLength(10);
	});

	it('não grava outro snapshot sem mudança; grava quando o preço muda e depois de 24 h', async () => {
		const { source } = await seed(env.DB);
		await checkSource(env.DB, source.id, NOW, deps(fakeFetcher()));

		const unchanged = await checkSource(env.DB, source.id, NOW + HOUR, deps(fakeFetcher()));
		expect(unchanged.snapshotRecorded).toBe(false);
		expect(await countSnapshots(source.id)).toBe(1);
		expect((await getSource(env.DB, source.id))?.lastCheckedAt).toBe(NOW + HOUR);

		const cheaper = deps(fakeFetcher({ html: partial.replaceAll('"price":20000', '"price":18800') }));
		expect((await checkSource(env.DB, source.id, NOW + 2 * HOUR, cheaper)).snapshotRecorded).toBe(true);
		expect(await countSnapshots(source.id)).toBe(2);

		expect((await checkSource(env.DB, source.id, NOW + 26 * HOUR, cheaper)).snapshotRecorded).toBe(true);
		expect(await countSnapshots(source.id)).toBe(3);
	});

	it('tamanho que não está na página: esgotado, sem estoque conhecido e o intervalo de esgotado da Uoou', async () => {
		const { store, product } = await seed(env.DB);
		const gg = await createSource(
			env.DB,
			{ productId: product.id, storeId: store.id, url: 'https://www.loja-exemplo.com.br/produto/outra', sizeLabel: 'GG' },
			NOW,
		);
		const report = await checkSource(env.DB, gg.id, NOW, deps(fakeFetcher()));
		expect(report.state).toMatchObject({ available: false, stock: null });
		expect(report.nextCheckAt).toBe(NOW + 30 * MINUTE);
	});

	it('a variação aleatória chega a ±15% do intervalo', async () => {
		const { source } = await seed(env.DB);
		const early = await checkSource(env.DB, source.id, NOW, { fetcher: fakeFetcher(), random: () => 0 });
		expect(early.nextCheckAt).toBe(NOW + 8.5 * MINUTE);
		const late = await checkSource(env.DB, source.id, NOW, { fetcher: fakeFetcher(), random: () => 0.999999 });
		expect(late.nextCheckAt).toBe(NOW + 11.5 * MINUTE);
	});
});

describe('checkSource: falhas', () => {
	it('bloqueio com Retry-After espera o que a loja pediu, sem passar de 6 h', async () => {
		const { source } = await seed(env.DB);
		const askedFor = (seconds: number) =>
			deps(fakeFetcher({ status: 429, html: '', headers: new Headers({ 'retry-after': String(seconds) }) }));

		expect((await checkSource(env.DB, source.id, NOW, askedFor(3600))).nextCheckAt).toBe(NOW + HOUR);
		// Pedido menor que a espera crescente (1 h na segunda falha, porque o bloqueio começa nos 30 min do módulo): vale a espera.
		expect((await checkSource(env.DB, source.id, NOW + HOUR, askedFor(60))).nextCheckAt).toBe(NOW + 2 * HOUR);
		expect((await checkSource(env.DB, source.id, NOW + 2 * HOUR, askedFor(24 * 3600))).nextCheckAt).toBe(NOW + 8 * HOUR);
	});

	it('soma no fail_count, grava o erro, espera cada vez mais e mantém o último estado conhecido', async () => {
		const { source } = await seed(env.DB);
		await checkSource(env.DB, source.id, NOW, deps(fakeFetcher()));

		const broken = deps(fakeFetcher({ html: partial.replace('id="product-variants"', 'id="outro"') }));
		const first = await checkSource(env.DB, source.id, NOW + HOUR, broken);
		expect(first).toMatchObject({ outcome: 'module_broken', snapshotRecorded: false, nextCheckAt: NOW + HOUR + 15 * MINUTE });
		const second = await checkSource(env.DB, source.id, NOW + 2 * HOUR, broken);
		expect(second.nextCheckAt).toBe(NOW + 2 * HOUR + 30 * MINUTE);

		const saved = await getSource(env.DB, source.id);
		expect(saved).toMatchObject({
			failCount: 2,
			lastOutcome: 'module_broken',
			lastCheckedAt: NOW + 2 * HOUR,
			nextCheckAt: NOW + 2 * HOUR + 30 * MINUTE,
			priceCents: 20000,
			stock: 2,
		});
		expect(saved?.lastError?.message).toMatch(/^estoque:/);
		expect(await countSnapshots(source.id)).toBe(1);
	});

	it('página desconhecida grava status, URL final e título', async () => {
		const { source } = await seed(env.DB);
		await checkSource(env.DB, source.id, NOW, deps(fakeFetcher({ html: category })));
		expect((await getSource(env.DB, source.id))?.lastError).toEqual({
			message: 'página sem marcadores de produto',
			status: 200,
			finalUrl: source.url,
			title: 'CALÇAS Loja Uoou',
		});
	});

	it('erro de busca vira network_error', async () => {
		const { source } = await seed(env.DB);
		const timeout = deps(failingFetcher(new FetchError('timeout', 'sem resposta em 15000 ms')));
		const report = await checkSource(env.DB, source.id, NOW, timeout);
		expect(report).toMatchObject({ outcome: 'network_error', error: { message: 'sem resposta em 15000 ms' } });
		expect((await getSource(env.DB, source.id))?.failCount).toBe(1);
	});

	it('produto removido espera no máximo 2 h', async () => {
		const { source } = await seed(env.DB);
		await env.DB.prepare('UPDATE sources SET fail_count = 5 WHERE id = ?').bind(source.id).run();
		const report = await checkSource(env.DB, source.id, NOW, deps(fakeFetcher({ status: 404 })));
		expect(report).toMatchObject({ outcome: 'product_removed', nextCheckAt: NOW + 120 * MINUTE });
	});

	it('erro que não é de busca é bug: sobe sem gravar nada', async () => {
		const { source } = await seed(env.DB);
		await expect(checkSource(env.DB, source.id, NOW, deps(failingFetcher(new Error('bug'))))).rejects.toThrow('bug');
		expect(await getSource(env.DB, source.id)).toMatchObject({ lastCheckedAt: null, nextCheckAt: NOW });
	});

	it('ok depois de falhas zera o fail_count e limpa o erro', async () => {
		const { source } = await seed(env.DB);
		await checkSource(env.DB, source.id, NOW, deps(fakeFetcher({ status: 503 })));
		await checkSource(env.DB, source.id, NOW + HOUR, deps(fakeFetcher()));
		expect(await getSource(env.DB, source.id)).toMatchObject({ failCount: 0, lastError: null, lastOutcome: 'ok' });
	});

	it('fonte inexistente é erro', async () => {
		await expect(checkSource(env.DB, 999, NOW, deps(fakeFetcher()))).rejects.toThrow('fonte 999 não existe');
	});
});

describe('checkSource: headers no relatório', () => {
	it('leva só os headers de cache e de CDN, no ok e na falha', async () => {
		const { source } = await seed(env.DB);
		const headers = new Headers({
			age: '120',
			'cf-ray': 'abc-GRU',
			server: 'cloudflare',
			'set-cookie': 'sessao=x',
			'content-type': 'text/html',
		});
		expect((await checkSource(env.DB, source.id, NOW, deps(fakeFetcher({ headers })))).headers).toEqual({
			age: '120',
			'cf-ray': 'abc-GRU',
			server: 'cloudflare',
		});
		const blocked = await checkSource(env.DB, source.id, NOW + HOUR, deps(fakeFetcher({ status: 429, html: '', headers })));
		expect(blocked).toMatchObject({ outcome: 'blocked', headers: { 'cf-ray': 'abc-GRU' } });
	});

	it('sem nenhum desses headers, ou sem resposta, o campo não aparece', async () => {
		const { source } = await seed(env.DB);
		expect(await checkSource(env.DB, source.id, NOW, deps(fakeFetcher()))).not.toHaveProperty('headers');
		const noReply = await checkSource(env.DB, source.id, NOW + HOUR, deps(failingFetcher(new FetchError('timeout', 'sem resposta'))));
		expect(noReply).not.toHaveProperty('headers');
	});

	it('bloqueio na Shopify espera 1 h, mais que o intervalo normal dela', async () => {
		const { store, source } = await seed(env.DB);
		await env.DB.prepare("UPDATE stores SET adapter_id = 'shopify' WHERE id = ?").bind(store.id).run();
		const report = await checkSource(env.DB, source.id, NOW, deps(fakeFetcher({ status: 429, html: '' })));
		expect(report).toMatchObject({ outcome: 'blocked', nextCheckAt: NOW + HOUR });
	});
});

describe('checkSource: suspeita de loja fechada', () => {
	const closedHome = deps(fakeFetcher({ finalUrl: 'https://www.loja-exemplo.com.br/senha', html: '<title>Acesso restrito</title>' }));

	it('não conta como falha, olha a fonte de novo em 15 min e marca a conferência da loja para agora', async () => {
		const { source, store } = await seed(env.DB);
		const report = await checkSource(env.DB, source.id, NOW, closedHome);

		expect(report).toMatchObject({ outcome: 'store_closed', nextCheckAt: NOW + 15 * MINUTE });
		expect(await getSource(env.DB, source.id)).toMatchObject({ failCount: 0, lastOutcome: 'store_closed', lastCheckedAt: NOW });
		expect((await getStore(env.DB, store.id))?.nextCheckAt).toBe(NOW);
	});

	it('mantém as falhas anteriores sem somar', async () => {
		const { source } = await seed(env.DB);
		await checkSource(env.DB, source.id, NOW, deps(fakeFetcher({ status: 503 })));
		await checkSource(env.DB, source.id, NOW + HOUR, closedHome);
		expect((await getSource(env.DB, source.id))?.failCount).toBe(1);
	});

	it('não adia uma conferência já marcada para antes', async () => {
		const { source, store } = await seed(env.DB);
		await checkSource(env.DB, source.id, NOW, closedHome);
		await checkSource(env.DB, source.id, NOW + HOUR, closedHome);
		expect((await getStore(env.DB, store.id))?.nextCheckAt).toBe(NOW);
	});

	it('não mexe numa loja que já está fechada', async () => {
		const { source, store } = await seed(env.DB);
		await env.DB.prepare("UPDATE stores SET status = 'closed' WHERE id = ?").bind(store.id).run();
		await checkSource(env.DB, source.id, NOW, closedHome);
		expect((await getStore(env.DB, store.id))?.nextCheckAt).toBeNull();
	});
});

describe('checkSource: loja fechada reconhecida pelo módulo', () => {
	it('fecha a loja direto, sem esperar a home', async () => {
		const { source, store } = await seed(env.DB);
		const closedPageUrl = 'https://www.loja-exemplo.com.br/fechado';
		uoou.detectClosed = (page) => page.html.includes('drop fechado');
		try {
			const report = await checkSource(env.DB, source.id, NOW, deps(fakeFetcher({ finalUrl: closedPageUrl, html: '<p>drop fechado</p>' })));
			expect(report).toMatchObject({ outcome: 'store_closed', storeClosed: true, nextCheckAt: NOW + 15 * MINUTE });
		} finally {
			delete uoou.detectClosed;
		}
		expect(await getStore(env.DB, store.id)).toMatchObject({
			status: 'closed',
			statusSince: NOW,
			closedUrl: closedPageUrl,
			nextCheckAt: NOW + 15 * MINUTE,
		});
	});
});

describe('checkSource: vários tamanhos', () => {
	it('outro tamanho volta com o mesmo preço e sem quantidade: avisa uma vez e grava o snapshot', async () => {
		const { store, source } = await seed(env.DB);
		await env.DB.prepare("UPDATE stores SET adapter_id = 'nuvemshop' WHERE id = ?").bind(store.id).run();
		await env.DB.prepare("UPDATE sources SET size_label = 'PP|M' WHERE id = ?").bind(source.id).run();
		// PP esgotado (estoque 0) e M disponível sem controle de estoque; depois o PP volta, também sem controle.
		const ppBack = nuvemshopUntracked
			.replace('&quot;stock&quot;:0', '&quot;stock&quot;:null')
			.replace('&quot;available&quot;:false', '&quot;available&quot;:true');
		expect(ppBack).not.toBe(nuvemshopUntracked);
		const sent: string[] = [];
		const check = (html: string, at: number) =>
			checkSource(env.DB, source.id, at, {
				fetcher: fakeFetcher({ html }),
				random: () => 0.5,
				notify: async (m) => {
					sent.push(m.html);
				},
			});

		await check(nuvemshopUntracked, NOW);
		const back = await check(ppBack, NOW + 30 * MINUTE);
		expect(back).toMatchObject({ snapshotRecorded: true, state: { available: true, stock: null, availableSizes: ['PP', 'M'] } });
		expect(sent).toHaveLength(1);
		expect(sent[0]).toContain('Voltou ao estoque: PP');

		const again = await check(ppBack, NOW + 60 * MINUTE);
		expect(again.snapshotRecorded).toBe(false);
		expect(sent).toHaveLength(1);
		// A fonte guarda cada tamanho; o alerta mostra os dois, sem a soma.
		expect((await getSource(env.DB, source.id))?.mySizes).toEqual([
			{ label: 'PP', available: true, stock: null },
			{ label: 'M', available: true, stock: null },
		]);
		expect(sent[0]).toContain('Tamanhos: PP disponível · M disponível');
	});

	it('trocar os tamanhos da fonte apaga a leitura de cada um', async () => {
		const { store, source } = await seed(env.DB);
		await env.DB.prepare("UPDATE stores SET adapter_id = 'nuvemshop' WHERE id = ?").bind(store.id).run();
		await env.DB.prepare("UPDATE sources SET size_label = 'PP|M' WHERE id = ?").bind(source.id).run();
		await checkSource(env.DB, source.id, NOW, { fetcher: fakeFetcher({ html: nuvemshopUntracked }), random: () => 0.5 });
		expect((await getSource(env.DB, source.id))?.mySizes).toHaveLength(2);

		await changeSourceSize(env.DB, { id: source.id, productId: source.productId }, 'M', NOW + MINUTE);
		expect((await getSource(env.DB, source.id))?.mySizes).toBeNull();
	});
});
