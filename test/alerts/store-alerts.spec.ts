import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { checkSource } from '../../src/check/check-source';
import { checkStore } from '../../src/check/check-store';
import type { CheckDeps } from '../../src/check/deps';
import { getActiveAlert } from '../../src/db/alerts';
import type { PageFetcher } from '../../src/fetcher';
import type { FetchedPage } from '../../src/stores/types';
import { uoou } from '../../src/stores/uoou';
import type { Notifier, TelegramMessage } from '../../src/telegram/client';
import { homeHtml } from '../check/home-html';
import { NOW, seed } from '../db/helpers';

const MINUTE = 60 * 1000;
const HOME = 'https://loja-exemplo.com.br/';

function homePage(overrides: Partial<FetchedPage> = {}): PageFetcher {
	return async (url) => ({ requestedUrl: url, finalUrl: url, status: 200, headers: new Headers(), html: homeHtml(40), ...overrides });
}

const aberta = homePage();
const fechada = homePage({ finalUrl: `${HOME}senha`, html: '<title>Acesso restrito</title>' });

function telegram() {
	const sent: TelegramMessage[] = [];
	let fail = false;
	const notify: Notifier = async (message) => {
		if (fail) throw new Error('o Telegram não respondeu em 10000 ms');
		sent.push(message);
	};
	return { sent, notify, setFail: (value: boolean) => (fail = value) };
}

function deps(fetcher: PageFetcher, notify: Notifier): CheckDeps {
	return { fetcher, random: () => 0.5, notify };
}

/** A fonte do seed redirecionou: sem suspeita, a home sozinha não fecha a loja. */
async function seedSuspect() {
	const seeded = await seed(env.DB);
	await env.DB.prepare("UPDATE sources SET last_outcome = 'store_closed' WHERE id = ?").bind(seeded.source.id).run();
	return seeded;
}

describe('alertas de loja', () => {
	it('loja fechou: avisa uma vez, com a página de bloqueio', async () => {
		const { store } = await seedSuspect();
		const bot = telegram();
		const t = Date.UTC(2026, 11, 8, 21, 39);

		const report = await checkStore(env.DB, store.id, t, deps(fechada, bot.notify));
		expect(report).toMatchObject({ change: 'closed', alerts: { types: ['store_closed'] } });
		expect(bot.sent[0].html).toBe(
			['<b>Loja fechou: Loja Exemplo</b>', 'Fechada desde 08/12 às 18:39.', `Página de bloqueio: ${HOME}senha`].join('\n'),
		);

		// Continua fechada na checagem seguinte: nada de novo.
		expect((await checkStore(env.DB, store.id, t + 15 * MINUTE, deps(fechada, bot.notify))).alerts).toBeUndefined();
		expect(bot.sent).toHaveLength(1);
	});

	it('se o Telegram falhar no fechamento, a checagem seguinte da home manda', async () => {
		const { store } = await seedSuspect();
		const bot = telegram();
		bot.setFail(true);
		expect((await checkStore(env.DB, store.id, NOW, deps(fechada, bot.notify))).alerts).toMatchObject({ error: expect.any(String) });

		bot.setFail(false);
		expect((await checkStore(env.DB, store.id, NOW + 15 * MINUTE, deps(fechada, bot.notify))).alerts).toEqual({ types: ['store_closed'] });
		// Desde quando: a hora do fechamento, não a da checagem que conseguiu avisar.
		expect(bot.sent[0].html).toContain('Fechada desde 30/11 às 09:00.');
	});

	it('loja reabriu: diz quanto tempo ficou fechada e libera o alerta de fechada', async () => {
		const { store } = await seedSuspect();
		const bot = telegram();
		await checkStore(env.DB, store.id, NOW, deps(fechada, bot.notify));

		const report = await checkStore(env.DB, store.id, NOW + 200 * MINUTE, deps(aberta, bot.notify));
		expect(report).toMatchObject({ change: 'reopened', alerts: { types: ['store_reopened'] } });
		expect(bot.sent[1].html).toContain('Ficou fechada por 3 h 20 min.');
		expect(await getActiveAlert(env.DB, { subjectType: 'store', subjectId: store.id, type: 'store_closed' })).toBeNull();
	});

	it('loja aberta sem mudança, ou home sem como avaliar: nada', async () => {
		const { store } = await seed(env.DB);
		const bot = telegram();
		expect((await checkStore(env.DB, store.id, NOW, deps(aberta, bot.notify))).alerts).toBeUndefined();
		expect((await checkStore(env.DB, store.id, NOW, deps(homePage({ status: 503 }), bot.notify))).alerts).toBeUndefined();
		expect(bot.sent).toEqual([]);
	});

	it('o detectClosed do módulo fecha a loja e avisa direto da checagem da fonte', async () => {
		const { source, store } = await seed(env.DB);
		const bot = telegram();
		const bloqueio = 'https://www.loja-exemplo.com.br/fechado';
		uoou.detectClosed = (page) => page.html.includes('drop fechado');
		try {
			const fetcher = homePage({ finalUrl: bloqueio, html: '<p>drop fechado</p>' });
			const report = await checkSource(env.DB, source.id, NOW, deps(fetcher, bot.notify));
			expect(report).toMatchObject({ storeClosed: true, alerts: { types: ['store_closed'] } });
		} finally {
			delete uoou.detectClosed;
		}
		expect(bot.sent[0].html).toContain(`Página de bloqueio: ${bloqueio}`);
		expect(await getActiveAlert(env.DB, { subjectType: 'store', subjectId: store.id, type: 'store_closed' })).toMatchObject({
			value: bloqueio,
		});
	});
});
