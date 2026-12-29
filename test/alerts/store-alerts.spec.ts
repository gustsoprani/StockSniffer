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
import partial from '../fixtures/uoou-produto-parcial.html?raw';

const MINUTE = 60 * 1000;
const HOME = 'https://loja-exemplo.com.br/';

function homePage(overrides: Partial<FetchedPage> = {}): PageFetcher {
	return async (url) => ({ requestedUrl: url, finalUrl: url, status: 200, headers: new Headers(), html: homeHtml(40), ...overrides });
}

const openHome = homePage();
const closedHome = homePage({ finalUrl: `${HOME}senha`, html: '<title>Acesso restrito</title>' });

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

		const report = await checkStore(env.DB, store.id, t, deps(closedHome, bot.notify));
		expect(report).toMatchObject({ change: 'closed', alerts: { types: ['store_closed'] } });
		expect(bot.sent[0].html).toBe(
			['<b>Loja fechou: Loja Exemplo</b>', 'Fechada desde 08/12 às 18:39.', `Página de bloqueio: ${HOME}senha`].join('\n'),
		);

		// Continua fechada na checagem seguinte: nada de novo.
		expect((await checkStore(env.DB, store.id, t + 15 * MINUTE, deps(closedHome, bot.notify))).alerts).toBeUndefined();
		expect(bot.sent).toHaveLength(1);
	});

	it('se o Telegram falhar no fechamento, a checagem seguinte da home manda', async () => {
		const { store } = await seedSuspect();
		const bot = telegram();
		bot.setFail(true);
		expect((await checkStore(env.DB, store.id, NOW, deps(closedHome, bot.notify))).alerts).toMatchObject({ error: expect.any(String) });

		bot.setFail(false);
		expect((await checkStore(env.DB, store.id, NOW + 15 * MINUTE, deps(closedHome, bot.notify))).alerts).toEqual({
			types: ['store_closed'],
		});
		// Desde quando: a hora do fechamento, não a da checagem que conseguiu avisar.
		expect(bot.sent[0].html).toContain('Fechada desde 30/11 às 09:00.');
	});

	it('loja reabriu: diz quanto tempo ficou fechada e libera o alerta de fechada', async () => {
		const { store } = await seedSuspect();
		const bot = telegram();
		await checkStore(env.DB, store.id, NOW, deps(closedHome, bot.notify));

		const report = await checkStore(env.DB, store.id, NOW + 200 * MINUTE, deps(openHome, bot.notify));
		expect(report).toMatchObject({ change: 'reopened', alerts: { types: ['store_reopened'] } });
		expect(bot.sent[1].html).toContain('Ficou fechada por 3 h 20 min.');
		expect(await getActiveAlert(env.DB, { subjectType: 'store', subjectId: store.id, type: 'store_closed' })).toBeNull();
	});

	describe('o aviso de reabertura que o Telegram não aceitou', () => {
		/** A loja fecha em NOW, com o aviso, e reabre 200 min depois com o Telegram fora. */
		async function reopenedInSilence() {
			const seeded = await seedSuspect();
			const bot = telegram();
			await checkStore(env.DB, seeded.store.id, NOW, deps(closedHome, bot.notify));
			bot.setFail(true);
			const reopenedAt = NOW + 200 * MINUTE;
			const report = await checkStore(env.DB, seeded.store.id, reopenedAt, deps(openHome, bot.notify));
			expect(report).toMatchObject({ change: 'reopened', alerts: { types: ['store_reopened'], error: expect.any(String) } });
			bot.sent.length = 0;
			return { ...seeded, bot, reopenedAt };
		}
		const activeClosed = (id: number) => getActiveAlert(env.DB, { subjectType: 'store', subjectId: id, type: 'store_closed' });
		const productPage = homePage({ html: partial });

		it('sai na checagem seguinte de uma peça, uma vez, com a hora da reabertura', async () => {
			const { store, source, bot, reopenedAt } = await reopenedInSilence();
			expect(await activeClosed(store.id)).not.toBeNull();

			const failed = await checkSource(env.DB, source.id, reopenedAt + MINUTE, deps(productPage, bot.notify));
			expect(failed.storeAlerts).toMatchObject({ storeId: store.id, alerts: { types: ['store_reopened'], error: expect.any(String) } });
			bot.setFail(false);
			const sent = await checkSource(env.DB, source.id, reopenedAt + 31 * MINUTE, deps(productPage, bot.notify));
			expect(sent.storeAlerts).toEqual({ storeId: store.id, alerts: { types: ['store_reopened'] } });
			expect(bot.sent.map((m) => m.html.split('\n'))).toEqual([
				[
					'<b>Loja reabriu: Loja Exemplo</b>',
					'Ficou fechada por 3 h 20 min e reabriu em 30/11 às 12:20. O aviso não saiu na hora; as peças dela já voltaram a ser checadas.',
				],
			]);
			expect(await activeClosed(store.id)).toBeNull();
			expect((await checkSource(env.DB, source.id, reopenedAt + 61 * MINUTE, deps(productPage, bot.notify))).storeAlerts).toBeUndefined();
		});

		it('loja ainda fechada, com a peça lida num toque em Checar: nada, quem reabre é a visita à home', async () => {
			const { store, source } = await seedSuspect();
			const bot = telegram();
			await checkStore(env.DB, store.id, NOW, deps(closedHome, bot.notify));
			const report = await checkSource(env.DB, source.id, NOW + MINUTE, deps(productPage, bot.notify));
			expect(report.outcome).toBe('ok');
			expect(report.storeAlerts).toBeUndefined();
			expect(await activeClosed(store.id)).not.toBeNull();
		});

		it('a página que não prova a loja aberta não manda', async () => {
			const { source, bot, reopenedAt } = await reopenedInSilence();
			bot.setFail(false);
			for (const fetcher of [closedHome, homePage({ status: 429, html: '' }), homePage({ status: 503, html: '' })]) {
				expect((await checkSource(env.DB, source.id, reopenedAt + MINUTE, deps(fetcher, bot.notify))).storeAlerts).toBeUndefined();
			}
			expect(bot.sent).toEqual([]);
		});
	});

	it('loja aberta sem mudança, ou home sem como avaliar: nada', async () => {
		const { store } = await seed(env.DB);
		const bot = telegram();
		expect((await checkStore(env.DB, store.id, NOW, deps(openHome, bot.notify))).alerts).toBeUndefined();
		expect((await checkStore(env.DB, store.id, NOW, deps(homePage({ status: 503 }), bot.notify))).alerts).toBeUndefined();
		expect(bot.sent).toEqual([]);
	});

	it('o detectClosed do módulo fecha a loja e avisa direto da checagem da fonte', async () => {
		const { source, store } = await seed(env.DB);
		const bot = telegram();
		const closedPageUrl = 'https://www.loja-exemplo.com.br/fechado';
		uoou.detectClosed = (page) => page.html.includes('drop fechado');
		try {
			const fetcher = homePage({ finalUrl: closedPageUrl, html: '<p>drop fechado</p>' });
			const report = await checkSource(env.DB, source.id, NOW, deps(fetcher, bot.notify));
			expect(report).toMatchObject({ storeClosed: true, alerts: { types: ['store_closed'] } });
		} finally {
			delete uoou.detectClosed;
		}
		expect(bot.sent[0].html).toContain(`Página de bloqueio: ${closedPageUrl}`);
		expect(await getActiveAlert(env.DB, { subjectType: 'store', subjectId: store.id, type: 'store_closed' })).toMatchObject({
			value: closedPageUrl,
		});
	});
});
