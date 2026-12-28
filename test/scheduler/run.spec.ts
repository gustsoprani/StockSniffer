import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import type { CheckDeps } from '../../src/check/check-source';
import { RESERVATION_MS } from '../../src/config';
import { createProduct } from '../../src/db/products';
import { createSource, getSource } from '../../src/db/sources';
import { closeStore, createStore, getStore } from '../../src/db/stores';
import { runDueChecks } from '../../src/scheduler/run';
import { homeHtml } from '../check/home-html';
import { NOW, seed } from '../db/helpers';
import parcial from '../fixtures/uoou-produto-parcial.html?raw';

const MINUTE = 60 * 1000;

const DEPS: CheckDeps = {
	fetcher: async (url) => ({ requestedUrl: url, finalUrl: url, status: 200, headers: new Headers(), html: parcial }),
	random: () => 0.5,
};

/** Quatro lojas; a loja A tem duas fontes vencidas. Vencimentos em minutos antes de NOW. */
async function seedStores() {
	const product = await createProduct(env.DB, { name: 'Calça', desiredSize: '42' }, NOW);
	const add = async (domain: string, slug: string, minutesLate: number) => {
		const store = await createStore(env.DB, { domain, adapterId: 'uoou', name: domain }, NOW);
		return { store, source: await addSource(product.id, store.id, `${domain}/${slug}`, minutesLate) };
	};
	const addSource = (productId: number, storeId: number, path: string, minutesLate: number) =>
		createSource(env.DB, { productId, storeId, url: `https://${path}`, sizeLabel: '42', nextCheckAt: NOW - minutesLate * MINUTE }, NOW);

	const a = await add('a.com.br', 'p1', 40);
	const a2 = await addSource(product.id, a.store.id, 'a.com.br/p2', 30);
	const b = await add('b.com.br', 'p1', 20);
	const c = await add('c.com.br', 'p1', 10);
	const d = await add('d.com.br', 'p1', 5);
	return { a1: a.source, a2, b: b.source, c: c.source, d: d.source };
}

describe('runDueChecks', () => {
	it('checa até 3 fontes vencidas, uma por loja, das mais atrasadas para as menos', async () => {
		const { a1, a2, b, c, d } = await seedStores();
		const report = await runDueChecks(env.DB, NOW, DEPS);

		expect(report.errors).toEqual([]);
		expect(report.checked.map((r) => r.sourceId)).toEqual([a1.id, b.id, c.id]);
		for (const id of [a1.id, b.id, c.id]) {
			expect(await getSource(env.DB, id)).toMatchObject({ lastCheckedAt: NOW, lastOutcome: 'ok', nextCheckAt: NOW + 10 * MINUTE });
		}
		for (const id of [a2.id, d.id]) {
			expect(await getSource(env.DB, id)).toMatchObject({ lastCheckedAt: null });
		}
	});

	it('a execução seguinte pega as que sobraram', async () => {
		const { a2, d } = await seedStores();
		await runDueChecks(env.DB, NOW, DEPS);
		const report = await runDueChecks(env.DB, NOW + MINUTE, DEPS);
		expect(report.checked.map((r) => r.sourceId)).toEqual([a2.id, d.id]);
	});

	it('o erro de uma fonte não impede as outras; ela fica reservada', async () => {
		const { a1, b, c } = await seedStores();
		const deps: CheckDeps = {
			...DEPS,
			fetcher: async (url) => {
				if (url === b.url) throw new Error('bug no módulo');
				return DEPS.fetcher(url);
			},
		};
		const report = await runDueChecks(env.DB, NOW, deps);

		expect(report.checked.map((r) => r.sourceId)).toEqual([a1.id, c.id]);
		expect(report.errors).toEqual([{ subject: 'source', id: b.id, message: 'bug no módulo' }]);
		expect(await getSource(env.DB, b.id)).toMatchObject({ lastCheckedAt: null, nextCheckAt: NOW + RESERVATION_MS });
	});

	it('sem fonte vencida, não faz nada', async () => {
		await seedStores();
		expect(await runDueChecks(env.DB, NOW - 60 * MINUTE, DEPS)).toEqual({ stores: [], checked: [], errors: [] });
	});
});

/** Na raiz do domínio devolve uma home aberta; no resto, a página de produto. */
const WITH_HOME: CheckDeps = {
	...DEPS,
	fetcher: async (url) => {
		const html = new URL(url).pathname === '/' ? homeHtml(40) : parcial;
		return { requestedUrl: url, finalUrl: url, status: 200, headers: new Headers(), html };
	},
};

describe('runDueChecks: estado da loja', () => {
	it('a home vencida é checada antes e conta como a visita da loja', async () => {
		const { a1, a2, b, c } = await seedStores();
		const a = a1.storeId;
		await env.DB.prepare('UPDATE stores SET next_check_at = ? WHERE id = ?')
			.bind(NOW - MINUTE, a)
			.run();

		const report = await runDueChecks(env.DB, NOW, WITH_HOME);

		expect(report.stores).toMatchObject([{ storeId: a, verdict: 'open', change: 'none' }]);
		expect(report.checked.map((r) => r.sourceId)).toEqual([b.id, c.id]);
		for (const id of [a1.id, a2.id]) expect((await getSource(env.DB, id))?.lastCheckedAt).toBeNull();
	});

	it('depois da reabertura, a rodada pega várias fontes da loja, as esgotadas primeiro', async () => {
		const { a1, a2, b, c, d } = await seedStores();
		const a = a1.storeId;
		await closeStore(env.DB, a, { closedUrl: 'https://a.com.br/senha', nextCheckAt: NOW + 15 * MINUTE }, NOW);
		await env.DB.prepare('UPDATE sources SET available = 0 WHERE id = ?').bind(a2.id).run();

		const reabertura = await runDueChecks(env.DB, NOW + 15 * MINUTE, WITH_HOME);
		expect(reabertura.stores).toMatchObject([{ storeId: a, change: 'reopened' }]);
		expect(reabertura.checked.map((r) => r.sourceId)).toEqual([b.id, c.id]);
		expect((await getStore(env.DB, a))?.status).toBe('open');

		const rodada = await runDueChecks(env.DB, NOW + 16 * MINUTE, WITH_HOME);
		expect(rodada.stores).toEqual([]);
		expect(rodada.checked.map((r) => r.sourceId)).toEqual([d.id, a2.id, a1.id]);
	});

	it('home bloqueada com a loja aberta: as outras peças seguem no intervalo normal', async () => {
		const { store, product, source } = await seed(env.DB);
		const removed = 'https://www.loja-exemplo.com.br/produto/removida';
		await createSource(env.DB, { productId: product.id, storeId: store.id, url: removed, sizeLabel: '42' }, NOW);
		const home = 'https://loja-exemplo.com.br/';
		const visits = new Map<string, number>();
		const sent: string[] = [];
		const deps: CheckDeps = {
			random: () => 0.5,
			notify: async (message) => {
				sent.push(message.html);
			},
			fetcher: async (url) => {
				visits.set(url, (visits.get(url) ?? 0) + 1);
				const page = await DEPS.fetcher(url);
				if (url === removed) return { ...page, finalUrl: home, html: homeHtml(40) };
				return url === home ? { ...page, status: 429, html: '' } : page;
			},
		};

		// Um dia do Cron, minuto a minuto.
		for (let i = 0; i < 24 * 60; i++) await runDueChecks(env.DB, NOW + i * MINUTE, deps);

		// A cada 10 min, porque a fixture tem estoque baixo.
		expect(visits.get(source.url)).toBeGreaterThanOrEqual(140);
		// A cada 30 min, e não a cada nova suspeita (15 min).
		expect(visits.get(home)).toBeLessThanOrEqual(48);
		expect(await getStore(env.DB, store.id)).toMatchObject({ status: 'open', blockStreak: 0, blockedUntil: null });
		expect(sent).toEqual([]);
	}, 30_000);
});
