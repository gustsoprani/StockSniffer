import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import type { CheckDeps } from '../../src/check/check-source';
import { RESERVATION_MS } from '../../src/config';
import { createSource, getSource } from '../../src/db/sources';
import { closeStore, createStore, getStore } from '../../src/db/stores';
import { createProduct, setProductActive } from '../../src/db/products';
import { runDailyReport } from '../../src/report/run';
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

/** Do Cron ao Telegram, com um link que redireciona para a home e outro que segue a loja. */
describe('runDueChecks: link que redireciona', () => {
	const HOME = 'https://loja-exemplo.com.br/';
	const REMOVED = 'https://www.loja-exemplo.com.br/produto/removida';
	const HEALTHY = { url: 'https://example.com/hook', pendingUpdateCount: 0, lastErrorAt: null, lastErrorMessage: null };
	const DAY = 24 * 60 * MINUTE;

	/** `homeStatus`: o que a home responde. `closed`: a loja fechou, e as duas peças redirecionam. */
	async function setup(homeStatus: number, closed = false) {
		const { store, source } = await seed(env.DB);
		const product = await createProduct(env.DB, { name: 'Peça removida', desiredSize: '42' }, NOW);
		const removed = await createSource(env.DB, { productId: product.id, storeId: store.id, url: REMOVED, sizeLabel: '42' }, NOW);
		const sent: string[] = [];
		let telegramDown = false;
		const notify: NonNullable<CheckDeps['notify']> = async (message) => {
			if (telegramDown) throw new Error('o Telegram não respondeu em 10000 ms');
			sent.push(message.html);
		};
		const fetcher: CheckDeps['fetcher'] = async (url) => {
			const page = await DEPS.fetcher(url);
			if (url === HOME) return homeStatus === 200 ? { ...page, html: homeHtml(40) } : { ...page, status: homeStatus, html: '' };
			return url === REMOVED || closed ? { ...page, finalUrl: HOME, html: homeHtml(40) } : page;
		};
		// De 5 em 5 min, e não a cada minuto como o Cron: dá o mesmo resultado e roda mais rápido.
		const run = async (from: number, to: number) => {
			for (let at = from; at < to; at += 5 * MINUTE) await runDueChecks(env.DB, at, { fetcher, random: () => 0.5, notify });
		};
		// Terça: fora do dia do resumo, só sai mensagem com problema.
		const daily = () => runDailyReport(env.DB, NOW + DAY, { notify, webhookInfo: async () => HEALTHY });
		return { source, removed, product, sent, run, daily, setTelegramDown: (down: boolean) => (telegramDown = down) };
	}

	it('home respondendo: um alerta só, na 3ª falha seguida', async () => {
		const { removed, sent, run, daily } = await setup(200);
		await run(NOW, NOW + DAY);
		expect((await getSource(env.DB, removed.id))?.failCount).toBeGreaterThan(3);
		expect(sent).toHaveLength(1);
		expect(sent[0]).toContain('<b>Fonte com problema: Peça removida</b>');
		expect(sent[0]).toContain(
			`3 falhas seguidas. A página não parece de produto: HTTP 200, título &quot;Loja Exemplo&quot;, URL final ${HOME}.`,
		);
		expect(await daily()).toEqual({ sent: 'none', problems: [] });
	}, 30_000);

	it('se o Telegram falhar, a falha seguinte manda o alerta', async () => {
		const { removed, sent, run, setTelegramDown } = await setup(200);
		setTelegramDown(true);
		await run(NOW, NOW + 3 * 60 * MINUTE);
		expect((await getSource(env.DB, removed.id))?.failCount).toBeGreaterThanOrEqual(3);
		expect(sent).toEqual([]);
		setTelegramDown(false);
		await run(NOW + 3 * 60 * MINUTE, NOW + 12 * 60 * MINUTE);
		expect(sent).toHaveLength(1);
	}, 30_000);

	it('produto pausado não soma falha nem avisa', async () => {
		const { source, removed, product, sent, run } = await setup(200);
		await env.DB.prepare("UPDATE sources SET last_outcome = 'store_closed', fail_count = 2 WHERE id = ?").bind(removed.id).run();
		await setProductActive(env.DB, product.id, false, NOW);
		await env.DB.prepare('UPDATE stores SET next_check_at = ? WHERE id = ?').bind(NOW, source.storeId).run();
		await run(NOW, NOW + 5 * MINUTE);
		expect((await getSource(env.DB, removed.id))?.failCount).toBe(2);
		expect(sent).toEqual([]);
	});

	it('home bloqueada: a conferência diária avisa só do link que redireciona', async () => {
		const { removed, sent, run, daily } = await setup(429);
		await run(NOW, NOW + DAY);
		expect(sent).toEqual([]);
		const report = await daily();
		expect(report).toMatchObject({ sent: 'health', problems: [{ kind: 'closure_unconfirmed', product: { id: removed.productId } }] });
		expect(report.problems).toHaveLength(1);
	}, 30_000);

	it('loja que fechou com a home bloqueada: a conferência diária avisa das duas peças', async () => {
		const { run, daily } = await setup(429, true);
		await run(NOW, NOW + DAY);
		expect((await daily()).problems.map((p) => p.kind)).toEqual(['closure_unconfirmed', 'closure_unconfirmed']);
	}, 30_000);
});
