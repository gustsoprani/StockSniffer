import { env } from 'cloudflare:workers';
import { describe, expect, it, vi } from 'vitest';
import type { CheckDeps } from '../../src/check/check-source';
import { RESERVATION_MS } from '../../src/config';
import { getSource } from '../../src/db/sources';
import { closeStore, getStore, getStoreByDomain } from '../../src/db/stores';
import { createTrackedProduct, setProductActive } from '../../src/db/products';
import { runDailyReport } from '../../src/report/run';
import { homeHtml } from '../check/home-html';
import { NOW, createProduct, createSource, createStore, seed } from '../db/helpers';
import { runDue } from './helpers';
import partial from '../fixtures/uoou-produto-parcial.html?raw';

const MINUTE = 60 * 1000;

const DEPS: CheckDeps = {
	fetcher: async (url) => ({ requestedUrl: url, finalUrl: url, status: 200, headers: new Headers(), html: partial }),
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
		const report = await runDue(NOW, DEPS);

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
		await runDue(NOW, DEPS);
		const report = await runDue(NOW + MINUTE, DEPS);
		expect(report.checked.map((r) => r.sourceId)).toEqual([a2.id, d.id]);
	});

	it('o erro de uma fonte não impede as outras; ela volta em 5 min', async () => {
		vi.spyOn(console, 'error').mockImplementationOnce(() => {});
		const { a1, b, c } = await seedStores();
		const deps: CheckDeps = {
			...DEPS,
			fetcher: async (url) => {
				if (url === b.url) throw new Error('bug no módulo');
				return DEPS.fetcher(url);
			},
		};
		const report = await runDue(NOW, deps);

		expect(report.checked.map((r) => r.sourceId)).toEqual([a1.id, c.id]);
		expect(report.errors).toEqual([{ subject: 'source', id: b.id, message: 'bug no módulo' }]);
		expect(await getSource(env.DB, b.id)).toMatchObject({ lastOutcome: 'robot_error', failCount: 1, nextCheckAt: NOW + RESERVATION_MS });
	});

	it('duas execuções ao mesmo tempo não visitam a mesma fonte: a reserva é de quem chega antes', async () => {
		await seedStores();
		const visited: string[] = [];
		const deps: CheckDeps = {
			...DEPS,
			fetcher: async (url) => {
				visited.push(url);
				return DEPS.fetcher(url);
			},
		};
		const reports = await Promise.all([runDue(NOW, deps), runDue(NOW, deps)]);

		expect(reports.flatMap((r) => r.errors)).toEqual([]);
		expect(visited.toSorted()).toEqual(['https://a.com.br/p1', 'https://b.com.br/p1', 'https://c.com.br/p1']);
	});

	it('sem fonte vencida, não faz nada', async () => {
		await seedStores();
		expect(await runDue(NOW - 60 * MINUTE, DEPS)).toEqual({ stores: [], checked: [], errors: [] });
	});
});

/** Na raiz do domínio devolve uma home aberta; no resto, a página de produto. */
const WITH_HOME: CheckDeps = {
	...DEPS,
	fetcher: async (url) => {
		const html = new URL(url).pathname === '/' ? homeHtml(40) : partial;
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

		const report = await runDue(NOW, WITH_HOME);

		expect(report.stores).toMatchObject([{ storeId: a, verdict: 'open', change: 'none' }]);
		expect(report.checked.map((r) => r.sourceId)).toEqual([b.id, c.id]);
		for (const id of [a1.id, a2.id]) expect((await getSource(env.DB, id))?.lastCheckedAt).toBeNull();
	});

	it('duas execuções ao mesmo tempo: só quem reservou a loja visita a home, e a outra não visita as peças dela', async () => {
		const { a1 } = await seedStores();
		await env.DB.prepare('UPDATE stores SET next_check_at = ? WHERE id = ?')
			.bind(NOW - MINUTE, a1.storeId)
			.run();
		const visited: string[] = [];
		const deps: CheckDeps = {
			...WITH_HOME,
			fetcher: async (url) => {
				visited.push(url);
				return WITH_HOME.fetcher(url);
			},
		};
		await Promise.all([runDue(NOW, deps), runDue(NOW, deps)]);
		expect(visited.filter((url) => url.startsWith('https://a.com.br/'))).toEqual(['https://a.com.br/']);
	});

	it('depois da reabertura, a rodada pega várias fontes da loja, as esgotadas primeiro', async () => {
		const { a1, a2, b, c, d } = await seedStores();
		const a = a1.storeId;
		await closeStore(env.DB, a, { closedUrl: 'https://a.com.br/senha', nextCheckAt: NOW + 15 * MINUTE }, NOW);
		await env.DB.prepare('UPDATE sources SET available = 0 WHERE id = ?').bind(a2.id).run();

		const reopening = await runDue(NOW + 15 * MINUTE, WITH_HOME);
		expect(reopening.stores).toMatchObject([{ storeId: a, change: 'reopened' }]);
		expect(reopening.checked.map((r) => r.sourceId)).toEqual([b.id, c.id]);
		expect((await getStore(env.DB, a))?.status).toBe('open');

		const round = await runDue(NOW + 16 * MINUTE, WITH_HOME);
		expect(round.stores).toEqual([]);
		expect(round.checked.map((r) => r.sourceId)).toEqual([d.id, a2.id, a1.id]);
	});

	it('home bloqueada com a loja aberta: as outras peças seguem no intervalo normal', async () => {
		const { store, product, source } = await seed(env.DB);
		const removed = 'https://www.loja-exemplo.com.br/produto/removida';
		await createSource(env.DB, { productId: product.id, storeId: store.id, url: removed, sizeLabel: '42' }, NOW);
		const home = 'https://www.loja-exemplo.com.br/';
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
		for (let i = 0; i < 24 * 60; i++) await runDue(NOW + i * MINUTE, deps);

		// A cada 10 min, porque a fixture tem estoque baixo.
		expect(visits.get(source.url)).toBeGreaterThanOrEqual(140);
		// A cada 30 min, e não a cada nova suspeita (15 min).
		expect(visits.get(home)).toBeLessThanOrEqual(48);
		expect(await getStore(env.DB, store.id)).toMatchObject({ status: 'open', blockStreak: 0, blockedUntil: null });
		expect(sent).toEqual([]);
	}, 30_000);
});

it('runDueChecks: a loja nova tem a home visitada no minuto seguinte ao cadastro, para guardar a referência', async () => {
	const input = {
		name: 'Calça',
		sizeLabel: '42',
		targetPriceCents: null,
		url: 'https://www.loja-nova.com.br/produto/calca-teste',
		store: { domain: 'loja-nova.com.br', adapterId: 'uoou', name: 'Loja Nova' },
		check: {
			checkedAt: NOW,
			state: { priceCents: 20000, pixPriceCents: null, listPriceCents: null, available: true, stock: 5 },
			sizes: [{ label: '42', available: true, stock: 5 }],
			imageUrl: null,
			nextCheckAt: NOW + 30 * MINUTE,
			alerts: [],
		},
	};
	await createTrackedProduct(env.DB, input, NOW);
	const report = await runDue(NOW + MINUTE, WITH_HOME);
	expect(report.stores).toMatchObject([{ verdict: 'open', change: 'none', nextCheckAt: null }]);
	expect(await getStoreByDomain(env.DB, 'loja-nova.com.br')).toMatchObject({
		homeFinalUrl: 'https://www.loja-nova.com.br/',
		homeLinkCount: 40,
		nextCheckAt: null,
	});
});

/** Do Cron ao Telegram, com a home que passou a ter poucos links: para a regra, a loja está sempre fechada. */
describe('runDueChecks: home que parece fechada para sempre', () => {
	const HOME = 'https://www.loja-exemplo.com.br/';
	const REMOVED = `${HOME}produto/removida`;
	const HOUR = 60 * MINUTE;

	async function setup() {
		const { store } = await seed(env.DB);
		const product = await createProduct(env.DB, { name: 'Peça removida', desiredSize: '42' }, NOW);
		await createSource(env.DB, { productId: product.id, storeId: store.id, url: REMOVED, sizeLabel: '42' }, NOW);
		const site = { closed: false, homeLinks: 40, removed: false, html: partial };
		/** O título de cada mensagem mandada. */
		const sent: string[] = [];
		const fetcher: CheckDeps['fetcher'] = async (url) => {
			const page = await DEPS.fetcher(url);
			if (site.closed) return { ...page, finalUrl: `${HOME}senha`, html: '<title>Acesso restrito</title>' };
			if (url === HOME) return { ...page, html: homeHtml(site.homeLinks) };
			return url === REMOVED && site.removed ? { ...page, finalUrl: HOME, html: homeHtml(site.homeLinks) } : { ...page, html: site.html };
		};
		const notify: NonNullable<CheckDeps['notify']> = async (message) => {
			sent.push(message.html.split('\n')[0]);
		};
		// Sorteio que se espalha por [0, 1) e dá sempre a mesma sequência.
		let drawn = 0;
		const random = () => (drawn = (drawn + 0.618) % 1);
		let at = NOW;
		/** De 5 em 5 min, e não a cada minuto como o Cron: dá o mesmo resultado e roda mais rápido. */
		const run = async (ms: number) => {
			for (const end = at + ms; at < end; at += 5 * MINUTE) await runDue(at, { fetcher, random, notify });
		};
		return { store, site, sent, run };
	}

	it('loja que fecha e volta com a home nova: um aviso de cada, e a queda de preço chega', async () => {
		const { store, site, sent, run } = await setup();
		await run(2 * HOUR);
		site.closed = true;
		await run(6 * HOUR);
		expect(sent).toEqual(['<b>Loja fechou: Loja Exemplo</b>']);

		Object.assign(site, { closed: false, homeLinks: 8, removed: true });
		await run(12 * HOUR);
		expect(sent.slice(1)).toEqual(['<b>Loja reabriu: Loja Exemplo</b>', '<b>Fonte com problema: Peça removida</b>']);
		expect((await getStore(env.DB, store.id))?.status).toBe('open');

		site.html = partial.replaceAll('R$ 190,00', 'R$ 170,00');
		await run(2 * HOUR);
		expect(sent.slice(3)).toHaveLength(1);
		expect(sent[3]).toContain('Calça de teste');
	}, 30_000);

	it('uma peça removida e outra lida: a loja nunca é dada como fechada', async () => {
		const { store, site, sent, run } = await setup();
		await run(HOUR);
		Object.assign(site, { homeLinks: 8, removed: true });
		await run(24 * HOUR);
		expect(sent).toEqual(['<b>Fonte com problema: Peça removida</b>']);
		expect(await getStore(env.DB, store.id)).toMatchObject({ status: 'open', statusSince: NOW });
	}, 30_000);
});

/** Do Cron ao Telegram, com um link que redireciona para a home e outro que segue a loja. */
describe('runDueChecks: link que redireciona', () => {
	const HOME = 'https://www.loja-exemplo.com.br/';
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
			for (let at = from; at < to; at += 5 * MINUTE) await runDue(at, { fetcher, random: () => 0.5, notify });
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
