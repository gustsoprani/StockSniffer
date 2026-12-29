import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { checkSource } from '../../src/check/check-source';
import { checkStore } from '../../src/check/check-store';
import type { CheckDeps } from '../../src/check/deps';
import { listActiveAlertTypes } from '../../src/db/alerts';
import { createProduct } from '../../src/db/products';
import { createSource, getSource, listDueSources } from '../../src/db/sources';
import { closeStore, confirmStoreOpen, createStore, getStore, listDueStores } from '../../src/db/stores';
import { FetchError, type PageFetcher } from '../../src/fetcher';
import type { FetchedPage } from '../../src/stores/types';
import type { Notifier, TelegramMessage } from '../../src/telegram/client';
import { NOW, seed } from '../db/helpers';
import parcial from '../fixtures/uoou-produto-parcial.html?raw';
import { homeHtml } from './home-html';

const MINUTE = 60 * 1000;
const HOME = 'https://www.loja-exemplo.com.br/';

/** Buscador falso que anota as URLs pedidas; devolve uma home aberta, com o que for trocado. */
function homeFetcher(overrides: Partial<FetchedPage> = {}) {
	const requested: string[] = [];
	const fetcher: PageFetcher = async (url) => {
		requested.push(url);
		return { requestedUrl: url, finalUrl: url, status: 200, headers: new Headers(), html: homeHtml(40), ...overrides };
	};
	return { fetcher, requested };
}

function deps(fetcher: PageFetcher): CheckDeps {
	return { fetcher, random: () => 0.5 };
}

const aberta = () => deps(homeFetcher().fetcher);
const fechada = () => deps(homeFetcher({ finalUrl: `${HOME}senha`, html: '<title>Acesso restrito</title>' }).fetcher);

/** A fonte do seed vê a página de senha: suspeita de loja fechada, com a home marcada para agora. */
async function seedSuspect() {
	const seeded = await seed(env.DB);
	const senha = homeFetcher({ finalUrl: 'https://www.loja-exemplo.com.br/senha', html: '<title>Acesso restrito</title>' });
	await checkSource(env.DB, seeded.source.id, NOW, { fetcher: senha.fetcher, random: () => 0.5 });
	return seeded;
}

async function seedClosed() {
	const seeded = await seed(env.DB);
	await closeStore(env.DB, seeded.store.id, { closedUrl: `${HOME}senha`, nextCheckAt: NOW + 15 * MINUTE }, NOW);
	return seeded;
}

describe('checkStore: loja aberta com suspeita', () => {
	it('busca a home no host do link da peça', async () => {
		const { store } = await seedSuspect();
		const { fetcher, requested } = homeFetcher();
		await checkStore(env.DB, store.id, NOW + MINUTE, deps(fetcher));
		expect(requested).toEqual([HOME]);
	});

	it('home fechada: fecha a loja e checa a home de novo em 15 min', async () => {
		const { store } = await seedSuspect();
		const t = NOW + MINUTE;
		const report = await checkStore(env.DB, store.id, t, fechada());

		expect(report).toEqual({
			storeId: store.id,
			verdict: 'closed',
			reason: `a home redirecionou para ${HOME}senha`,
			change: 'closed',
			nextCheckAt: t + 15 * MINUTE,
		});
		expect(await getStore(env.DB, store.id)).toMatchObject({
			status: 'closed',
			statusSince: t,
			closedUrl: `${HOME}senha`,
			nextCheckAt: t + 15 * MINUTE,
			lastCheckedAt: t,
		});
	});

	it('home aberta: guarda a referência e as fontes suspeitas viram página desconhecida, com espera crescente', async () => {
		const { store, product, source } = await seedSuspect();
		// Uma falha antes da suspeita: a página desconhecida conta como a segunda (30 min).
		await env.DB.prepare('UPDATE sources SET fail_count = 1 WHERE id = ?').bind(source.id).run();
		const outra = await createSource(
			env.DB,
			{
				productId: product.id,
				storeId: store.id,
				url: 'https://www.loja-exemplo.com.br/produto/outra',
				sizeLabel: 'M',
				nextCheckAt: NOW + 60 * MINUTE,
			},
			NOW,
		);

		const t = NOW + MINUTE;
		const report = await checkStore(env.DB, store.id, t, aberta());

		expect(report).toEqual({ storeId: store.id, verdict: 'open', linkCount: 40, change: 'suspicion_cleared', nextCheckAt: null });
		expect(await getStore(env.DB, store.id)).toMatchObject({
			status: 'open',
			statusSince: NOW,
			nextCheckAt: null,
			lastCheckedAt: t,
			homeFinalUrl: HOME,
			homeTitle: 'Loja Exemplo',
			homeLinkCount: 40,
			homeCheckedAt: t,
		});
		expect(await getSource(env.DB, source.id)).toMatchObject({ lastOutcome: 'unknown_page', failCount: 2, nextCheckAt: t + 30 * MINUTE });
		expect(await getSource(env.DB, outra.id)).toMatchObject({ lastOutcome: null, nextCheckAt: NOW + 60 * MINUTE });
	});

	it('home aberta sem fonte suspeita: só atualiza a referência', async () => {
		const { store } = await seed(env.DB);
		const report = await checkStore(env.DB, store.id, NOW, aberta());
		expect(report).toMatchObject({ verdict: 'open', change: 'none', nextCheckAt: null });
		expect((await getStore(env.DB, store.id))?.homeLinkCount).toBe(40);
	});

	it('home sem como avaliar: a loja fica aberta, a suspeita continua e a home volta em 15 min', async () => {
		const { store, source } = await seedSuspect();
		const t = NOW + MINUTE;
		const report = await checkStore(env.DB, store.id, t, deps(homeFetcher({ status: 503 }).fetcher));

		expect(report).toEqual({ storeId: store.id, verdict: 'unknown', reason: 'HTTP 503', change: 'none', nextCheckAt: t + 15 * MINUTE });
		expect(await getStore(env.DB, store.id)).toMatchObject({ status: 'open', nextCheckAt: t + 15 * MINUTE, lastCheckedAt: t });
		expect((await getSource(env.DB, source.id))?.lastOutcome).toBe('store_closed');
	});

	it('erro de busca também conta como sem como avaliar', async () => {
		const { store } = await seedSuspect();
		const semRede: PageFetcher = async () => {
			throw new FetchError('network', 'falha de DNS');
		};
		expect(await checkStore(env.DB, store.id, NOW, deps(semRede))).toMatchObject({ verdict: 'unknown', reason: 'falha de DNS' });
	});
});

describe('checkStore: loja fechada', () => {
	it('home aberta: reabre e deixa as fontes ativas vencidas agora, sem tocar na pausada', async () => {
		const { store, product, source } = await seedClosed();
		const pausada = await createSource(
			env.DB,
			{
				productId: product.id,
				storeId: store.id,
				url: 'https://www.loja-exemplo.com.br/produto/pausada',
				sizeLabel: 'M',
				nextCheckAt: NOW + 60 * MINUTE,
			},
			NOW,
		);
		await env.DB.prepare('UPDATE sources SET active = 0 WHERE id = ?').bind(pausada.id).run();
		await env.DB.prepare('UPDATE sources SET next_check_at = ? WHERE id = ?')
			.bind(NOW + 60 * MINUTE, source.id)
			.run();

		const t = NOW + 2 * 60 * MINUTE;
		const report = await checkStore(env.DB, store.id, t, aberta());

		expect(report).toEqual({ storeId: store.id, verdict: 'open', linkCount: 40, change: 'reopened', nextCheckAt: null });
		expect(await getStore(env.DB, store.id)).toMatchObject({
			status: 'open',
			statusSince: t,
			closedUrl: null,
			nextCheckAt: null,
			homeLinkCount: 40,
		});
		expect((await getSource(env.DB, source.id))?.nextCheckAt).toBe(t);
		expect((await getSource(env.DB, pausada.id))?.nextCheckAt).toBe(NOW + 60 * MINUTE);
	});

	it('home fechada: continua fechada desde a mesma hora, com a home de novo em 15 min', async () => {
		const { store } = await seedClosed();
		const t = NOW + 15 * MINUTE;
		const report = await checkStore(env.DB, store.id, t, fechada());

		expect(report).toMatchObject({ verdict: 'closed', change: 'none', nextCheckAt: t + 15 * MINUTE });
		expect(await getStore(env.DB, store.id)).toMatchObject({
			status: 'closed',
			statusSince: NOW,
			nextCheckAt: t + 15 * MINUTE,
			lastCheckedAt: t,
		});
	});

	it('home sem como avaliar: continua fechada', async () => {
		const { store } = await seedClosed();
		const report = await checkStore(env.DB, store.id, NOW + 15 * MINUTE, deps(homeFetcher({ status: 503 }).fetcher));
		expect(report).toMatchObject({ verdict: 'unknown', change: 'none' });
		expect(await getStore(env.DB, store.id)).toMatchObject({ status: 'closed', blockStreak: 0, lastReadAt: null });
	});
});

describe('checkStore: home bloqueando o robô', () => {
	const bloqueada = (headers = new Headers()) => homeFetcher({ status: 429, html: '', headers }).fetcher;

	function telegram() {
		const sent: TelegramMessage[] = [];
		const notify: Notifier = async (message) => {
			sent.push(message);
		};
		return { sent, notify };
	}

	it('loja aberta: adia só a home, sem pôr a loja em espera nem avisar', async () => {
		const { store, source } = await seedSuspect();
		const t = NOW + MINUTE;
		const until = t + 30 * MINUTE;
		const bot = telegram();
		const report = await checkStore(env.DB, store.id, t, { ...deps(bloqueada()), notify: bot.notify });

		expect(report).toEqual({
			storeId: store.id,
			verdict: 'blocked',
			reason: 'HTTP 429',
			change: 'none',
			nextCheckAt: until,
		});
		expect(bot.sent).toEqual([]);
		expect(await getStore(env.DB, store.id)).toMatchObject({ status: 'open', blockStreak: 0, blockedUntil: null, nextCheckAt: until });
		// A suspeita continua: o bloqueio não diz se a loja fechou.
		expect((await getSource(env.DB, source.id))?.lastOutcome).toBe('store_closed');
		expect(await listDueStores(env.DB, until - 1, 10)).toEqual([]);
		expect(await listDueStores(env.DB, until, 10)).toEqual([store.id]);
	});

	it.each([
		['aberta', seedSuspect],
		['fechada', seedClosed],
	])('loja %s: espera pelo menos o que o Retry-After pede', async (_status, seedStore) => {
		const { store } = await seedStore();
		const report = await checkStore(env.DB, store.id, NOW, deps(bloqueada(new Headers({ 'Retry-After': '7200' }))));
		expect(report.nextCheckAt).toBe(NOW + 120 * MINUTE);
	});

	it('loja aberta: a suspeita que se repete não antecipa a home já marcada', async () => {
		const { store, source } = await seedSuspect();
		await checkStore(env.DB, store.id, NOW, deps(bloqueada(new Headers({ 'Retry-After': '7200' }))));
		const again = await checkSource(env.DB, source.id, NOW + 15 * MINUTE, fechada());
		expect(again.outcome).toBe('store_closed');
		expect((await getStore(env.DB, store.id))?.nextCheckAt).toBe(NOW + 120 * MINUTE);
	});

	it('loja fechada: na 6ª tentativa seguida sai um alerta só, que diz que o robô não vê a reabertura', async () => {
		const { store } = await seedClosed();
		const bot = telegram();
		let at = NOW + 15 * MINUTE;
		for (let i = 1; i <= 7; i++) {
			const report = await checkStore(env.DB, store.id, at, { ...deps(bloqueada()), notify: bot.notify });
			expect(report.storeBlock?.streak).toBe(i);
			expect(report.alerts).toEqual(i === 6 ? { types: ['store_blocked'] } : undefined);
			at = report.nextCheckAt!;
		}
		expect(bot.sent).toHaveLength(1);
		expect(bot.sent[0].html).toContain('Para o robô, ela está fechada desde 30/11 às 09:00. Confira na loja se já reabriu.');
		expect((await getStore(env.DB, store.id))?.status).toBe('closed');

		// A home responde, ainda fechada: a loja sai da espera, e o alerta encerra em silêncio.
		const report = await checkStore(env.DB, store.id, at, fechada());
		expect(report).toMatchObject({ verdict: 'closed', change: 'none', storeReleased: true, nextCheckAt: at + 15 * MINUTE });
		expect(await getStore(env.DB, store.id)).toMatchObject({ blockStreak: 0, blockedUntil: null, lastReadAt: at });
		expect(await listActiveAlertTypes(env.DB, 'store', store.id)).not.toContain('store_blocked');
		expect(bot.sent.filter((m) => m.html.includes('bloqueando'))).toHaveLength(1);
	});

	it('home aberta depois do bloqueio: reabre, sai da espera e as fontes vencem agora', async () => {
		const { store, source } = await seedClosed();
		const blocked = await checkStore(env.DB, store.id, NOW, deps(bloqueada()));
		const at = blocked.nextCheckAt!;

		expect(await checkStore(env.DB, store.id, at, aberta())).toMatchObject({ change: 'reopened', storeReleased: true });
		expect(await getStore(env.DB, store.id)).toMatchObject({ status: 'open', blockStreak: 0, blockedUntil: null, lastReadAt: at });
		expect((await listDueSources(env.DB, at, 10)).map((s) => s.id)).toEqual([source.id]);
	});

	it('loja Shopify aberta, com suspeita: a home só é tentada de novo em 1 h', async () => {
		const { store } = await seedSuspect();
		await env.DB.prepare("UPDATE stores SET adapter_id = 'shopify' WHERE id = ?").bind(store.id).run();
		const report = await checkStore(env.DB, store.id, NOW, deps(bloqueada()));
		expect(report).toMatchObject({ verdict: 'blocked', change: 'none', nextCheckAt: NOW + 60 * MINUTE });
	});

	it('loja aberta já em espera por uma peça: a home não soma na sequência', async () => {
		const { store, source } = await seed(env.DB);
		const block = (await checkSource(env.DB, source.id, NOW, deps(bloqueada()))).storeBlock!;
		await checkStore(env.DB, store.id, block.until, deps(bloqueada()));
		expect(await getStore(env.DB, store.id)).toMatchObject({ blockStreak: 1, blockedUntil: block.until });
	});
});

/** Loja em que a home e cada peça respondem por conta própria; a peça fora de `pages` redireciona para a senha. */
function storeFetcher(home: Partial<FetchedPage>, pages: Record<string, Partial<FetchedPage>> = {}) {
	const requested: string[] = [];
	const fetcher: PageFetcher = async (url) => {
		requested.push(url);
		const base = { requestedUrl: url, finalUrl: url, status: 200, headers: new Headers() };
		if (url === HOME) return { ...base, html: homeHtml(40), ...home };
		if (pages[url]) return { ...base, html: parcial, ...pages[url] };
		return { ...base, finalUrl: `${HOME}senha`, html: '<title>Acesso restrito</title>' };
	};
	return { fetcher, requested };
}

/** Home que parece fechada sem estar: poucos links para a regra. */
const VITRINE = { html: homeHtml(8) };

function telegram() {
	const sent: string[] = [];
	const notify: Notifier = async (message) => {
		sent.push(message.html.split('\n')[0]);
	};
	return { sent, notify };
}

/** Mais uma peça da loja, com o último resultado dela. */
async function addPiece(seeded: Awaited<ReturnType<typeof seed>>, slug: string, outcome: string | null, checkedAt: number | null) {
	const url = `${HOME}produto/${slug}`;
	const { product, store } = seeded;
	const piece = await createSource(env.DB, { productId: product.id, storeId: store.id, url, sizeLabel: '42' }, NOW);
	await env.DB.prepare('UPDATE sources SET last_outcome = ?, last_checked_at = ?, next_check_at = ? WHERE id = ?')
		.bind(outcome, checkedAt, NOW + 60 * MINUTE, piece.id)
		.run();
	return piece;
}

describe('checkStore: a home parece fechada, mas uma peça abre', () => {
	it('loja aberta: não fecha, e a suspeita vira página desconhecida', async () => {
		const seeded = await seedSuspect();
		const outra = await addPiece(seeded, 'outra', 'ok', NOW - 20 * MINUTE);
		const shop = storeFetcher(VITRINE, { [outra.url]: {} });
		const bot = telegram();
		const report = await checkStore(env.DB, seeded.store.id, NOW + MINUTE, { ...deps(shop.fetcher), notify: bot.notify });

		expect(report).toEqual({
			storeId: seeded.store.id,
			verdict: 'closed',
			reason: '8 links internos, abaixo do mínimo de 15',
			probe: { sourceId: outra.id, outcome: 'ok' },
			change: 'suspicion_cleared',
			nextCheckAt: null,
		});
		expect(shop.requested).toEqual([HOME, outra.url]);
		expect(bot.sent).toEqual([]);
		expect(await getStore(env.DB, seeded.store.id)).toMatchObject({ status: 'open', nextCheckAt: null, homeLinkCount: null });
		expect(await getSource(env.DB, seeded.source.id)).toMatchObject({ lastOutcome: 'unknown_page', failCount: 1 });
		// A leitura serve só para decidir sobre a loja: a peça segue no horário dela.
		expect(await getSource(env.DB, outra.id)).toMatchObject({ lastCheckedAt: NOW - 20 * MINUTE, nextCheckAt: NOW + 60 * MINUTE });
	});

	it('a home nova, com o mínimo de links, vira a referência', async () => {
		const seeded = await seedSuspect();
		const { id } = seeded.store;
		await confirmStoreOpen(env.DB, id, { finalUrl: HOME, title: 'Loja Exemplo', linkCount: 200 }, NOW);
		const outra = await addPiece(seeded, 'outra', 'ok', NOW - 20 * MINUTE);
		const nova = storeFetcher({ html: homeHtml(30, 'Coleção nova') }, { [outra.url]: {} });
		expect(await checkStore(env.DB, id, NOW + MINUTE, deps(nova.fetcher))).toMatchObject({
			verdict: 'closed',
			change: 'suspicion_cleared',
		});
		expect(await getStore(env.DB, id)).toMatchObject({ homeTitle: 'Coleção nova', homeLinkCount: 30, homeCheckedAt: NOW + MINUTE });
		expect(await checkStore(env.DB, id, NOW + 2 * MINUTE, deps(nova.fetcher))).toMatchObject({ verdict: 'open' });
	});

	it('loja aberta: lê a peça que foi lida por último, e fecha se ela também redireciona', async () => {
		const seeded = await seedSuspect();
		await addPiece(seeded, 'removida', 'product_removed', NOW - MINUTE);
		await addPiece(seeded, 'antiga', 'ok', NOW - 50 * MINUTE);
		const recente = await addPiece(seeded, 'recente', 'ok', NOW - 10 * MINUTE);
		const shop = storeFetcher(VITRINE);
		const report = await checkStore(env.DB, seeded.store.id, NOW + MINUTE, deps(shop.fetcher));
		expect(shop.requested).toEqual([HOME, recente.url]);
		expect(report).toMatchObject({ change: 'closed', probe: { sourceId: recente.id, outcome: 'store_closed' } });
	});

	it('a suspeita de antes da reabertura não conta', async () => {
		const seeded = await seed(env.DB);
		await addPiece(seeded, 'outra', 'store_closed', NOW - 60 * MINUTE);
		const report = await checkStore(env.DB, seeded.store.id, NOW, deps(storeFetcher({}).fetcher));
		expect(report).toMatchObject({ verdict: 'open', change: 'none' });
	});

	it.each([
		['parece fechada', VITRINE],
		['bloqueia o robô', { status: 429, html: '' }],
		['está fora do ar', { status: 503, html: '' }],
	])('loja aberta sem suspeita e home que %s: não fecha nem volta à home', async (_name, home) => {
		const { store } = await seed(env.DB);
		await env.DB.prepare('UPDATE stores SET next_check_at = ? WHERE id = ?').bind(NOW, store.id).run();
		const shop = storeFetcher(home);
		const report = await checkStore(env.DB, store.id, NOW, deps(shop.fetcher));
		expect(report).toMatchObject({ change: 'none', nextCheckAt: null });
		expect(shop.requested).toEqual([HOME]);
		expect(await getStore(env.DB, store.id)).toMatchObject({ status: 'open', nextCheckAt: null, blockStreak: 0, lastCheckedAt: NOW });
	});

	it.each([
		['parece fechada', VITRINE],
		['bloqueia o robô', { status: 429, html: '' }],
		['está fora do ar', { status: 503, html: '' }],
	])('loja fechada e home que %s: a peça lida reabre a loja', async (_name, home) => {
		const { store, source } = await seedClosed();
		await env.DB.prepare('UPDATE stores SET block_streak = 2, blocked_until = ? WHERE id = ?').bind(NOW, store.id).run();
		const bot = telegram();
		const at = NOW + 15 * MINUTE;
		const shop = storeFetcher(home, { [source.url]: {} });
		const report = await checkStore(env.DB, store.id, at, { ...deps(shop.fetcher), notify: bot.notify });

		expect(report).toMatchObject({
			change: 'reopened',
			probe: { sourceId: source.id, outcome: 'ok' },
			nextCheckAt: null,
			storeReleased: true,
		});
		expect(bot.sent).toEqual(['<b>Loja reabriu: Loja Exemplo</b>']);
		expect(await getStore(env.DB, store.id)).toMatchObject({ status: 'open', statusSince: at, blockStreak: 0, blockedUntil: null });
		expect((await listDueSources(env.DB, at, 10)).map((s) => s.id)).toEqual([source.id]);
	});

	it('peça que abre e o módulo não lê também mostra a loja aberta; a que dá 404, não', async () => {
		const { store, source } = await seedClosed();
		const removida = storeFetcher(VITRINE, { [source.url]: { status: 404 } });
		expect(await checkStore(env.DB, store.id, NOW + 15 * MINUTE, deps(removida.fetcher))).toMatchObject({
			change: 'none',
			probe: { outcome: 'product_removed' },
		});
		const quebrada = storeFetcher(VITRINE, { [source.url]: { html: parcial.replace('id="product-variants"', 'id="outro"') } });
		expect(await checkStore(env.DB, store.id, NOW + 30 * MINUTE, deps(quebrada.fetcher))).toMatchObject({
			change: 'reopened',
			probe: { outcome: 'module_broken' },
		});
	});

	it('loja fechada: a peça é sorteada a cada visita', async () => {
		const seeded = await seedClosed();
		const outra = await addPiece(seeded, 'outra', 'ok', NOW);
		const shop = storeFetcher(VITRINE);
		await checkStore(env.DB, seeded.store.id, NOW + 15 * MINUTE, { fetcher: shop.fetcher, random: () => 0 });
		await checkStore(env.DB, seeded.store.id, NOW + 30 * MINUTE, { fetcher: shop.fetcher, random: () => 0.99 });
		expect(shop.requested).toEqual([HOME, seeded.source.url, HOME, outra.url]);
	});

	it('quando o módulo reconhece a página de senha, não lê nenhuma peça', async () => {
		const store = await createStore(env.DB, { domain: 'loja-shopify.com.br', adapterId: 'shopify', name: 'Loja Shopify' }, NOW);
		const product = await createProduct(env.DB, { name: 'Camiseta', desiredSize: 'M' }, NOW);
		const url = 'https://loja-shopify.com.br/products/camiseta-teste';
		await createSource(env.DB, { productId: product.id, storeId: store.id, url, sizeLabel: 'M' }, NOW);
		const senha = homeFetcher({ finalUrl: 'https://loja-shopify.com.br/password' });
		expect(await checkStore(env.DB, store.id, NOW, deps(senha.fetcher))).toMatchObject({ verdict: 'closed', change: 'closed' });
		await checkStore(env.DB, store.id, NOW + 15 * MINUTE, deps(senha.fetcher));
		expect(senha.requested).toEqual(['https://loja-shopify.com.br/', 'https://loja-shopify.com.br/']);
	});
});

it('checkStore: loja inexistente é erro', async () => {
	await expect(checkStore(env.DB, 999, NOW, aberta())).rejects.toThrow('loja 999 não existe');
});
