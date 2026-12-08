import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { checkSource } from '../../src/check/check-source';
import { checkStore } from '../../src/check/check-store';
import type { CheckDeps } from '../../src/check/deps';
import { createSource, getSource } from '../../src/db/sources';
import { closeStore, getStore } from '../../src/db/stores';
import { FetchError, type PageFetcher } from '../../src/fetcher';
import type { FetchedPage } from '../../src/stores/types';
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
		const report = await checkStore(env.DB, store.id, NOW + 15 * MINUTE, deps(homeFetcher({ status: 429 }).fetcher));
		expect(report).toMatchObject({ verdict: 'unknown', change: 'none' });
		expect((await getStore(env.DB, store.id))?.status).toBe('closed');
	});
});

it('checkStore: loja inexistente é erro', async () => {
	await expect(checkStore(env.DB, 999, NOW, aberta())).rejects.toThrow('loja 999 não existe');
});
