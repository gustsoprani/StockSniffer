import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { checkSource } from '../../src/check/check-source';
import { checkStore } from '../../src/check/check-store';
import type { CheckDeps } from '../../src/check/deps';
import { listActiveAlertTypes } from '../../src/db/alerts';
import { createSource, getSource, listDueSources } from '../../src/db/sources';
import { closeStore, getStore, listDueStores } from '../../src/db/stores';
import { FetchError, type PageFetcher } from '../../src/fetcher';
import type { FetchedPage } from '../../src/stores/types';
import type { Notifier, TelegramMessage } from '../../src/telegram/client';
import { NOW, seed } from '../db/helpers';
import { homeHtml } from './home-html';

const MINUTE = 60 * 1000;
const HOME = 'https://loja-exemplo.com.br/';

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
	it('busca a home pelo domínio da loja', async () => {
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

	it('loja aberta já em espera por uma peça: a home não soma na sequência', async () => {
		const { store, source } = await seed(env.DB);
		const block = (await checkSource(env.DB, source.id, NOW, deps(bloqueada()))).storeBlock!;
		await checkStore(env.DB, store.id, block.until, deps(bloqueada()));
		expect(await getStore(env.DB, store.id)).toMatchObject({ blockStreak: 1, blockedUntil: block.until });
	});
});

it('checkStore: loja inexistente é erro', async () => {
	await expect(checkStore(env.DB, 999, NOW, aberta())).rejects.toThrow('loja 999 não existe');
});
