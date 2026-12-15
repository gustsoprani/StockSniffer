import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { checkSource } from '../../src/check/check-source';
import type { CheckDeps } from '../../src/check/deps';
import { getActiveAlert, listActiveAlertTypes } from '../../src/db/alerts';
import { getLatestSnapshot } from '../../src/db/snapshots';
import { getSource } from '../../src/db/sources';
import type { PageFetcher } from '../../src/fetcher';
import type { FetchedPage } from '../../src/stores/types';
import { type Notifier, TelegramError, type TelegramMessage } from '../../src/telegram/client';
import { NOW, seed } from '../db/helpers';
import parcial from '../fixtures/uoou-produto-parcial.html?raw';

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** A fixture: tamanho 42 com 2 unidades, cartão R$ 297,41, Pix R$ 282,54 e "De" R$ 349,90. */
function page(overrides: Partial<FetchedPage> = {}): PageFetcher {
	return async (url) => ({ requestedUrl: url, finalUrl: url, status: 200, headers: new Headers(), html: parcial, ...overrides });
}

const pixAt = (text: string) => page({ html: parcial.replaceAll('R$ 282,54', text) });

/** Envio falso: guarda as mensagens; com `fail`, recusa como o Telegram fora do ar. */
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

describe('alertas de preço e estoque', () => {
	it('a primeira checagem só grava a linha de base', async () => {
		const { source } = await seed(env.DB);
		const bot = telegram();
		const report = await checkSource(env.DB, source.id, NOW, deps(page(), bot.notify));

		expect(bot.sent).toEqual([]);
		expect(report.alerts).toBeUndefined();
		// 2 unidades já é estoque baixo: o alerta abre em silêncio, para não sair na próxima checagem.
		expect(await listActiveAlertTypes(env.DB, 'source', source.id)).toEqual(new Set(['low_stock']));
	});

	it('queda de preço no Pix: manda a mensagem e grava a checagem', async () => {
		const { source } = await seed(env.DB);
		const bot = telegram();
		await checkSource(env.DB, source.id, NOW, deps(page(), bot.notify));
		const report = await checkSource(env.DB, source.id, NOW + HOUR, deps(pixAt('R$ 249,30'), bot.notify));

		expect(report.alerts).toEqual({ types: ['price_drop'] });
		expect(bot.sent).toHaveLength(1);
		expect(bot.sent[0].html).toContain('O preço no Pix caiu 12%: de R$ 282,54 para R$ 249,30, o menor desde o início do monitoramento');
		expect(bot.sent[0].buttons).toEqual([
			[
				{ text: 'Abrir na loja', url: source.url },
				{ text: 'Pausar', callbackData: `pause:${source.productId}` },
			],
		]);
		expect(bot.sent[0].photoUrl).toBe(
			'https://adaptive-images.uooucdn.com.br/tr:w-1100,h-1594,c-at_max,pr-true,q-90/a00001-teste00001/pv/62/72/8e/8546bfbdc2084556d8313c3abe.jpg',
		);
		expect((await getSource(env.DB, source.id))?.pixPriceCents).toBe(24930);
		expect((await getLatestSnapshot(env.DB, source.id))?.pixPriceCents).toBe(24930);
	});

	it('se o Telegram falhar, a checagem não grava o estado novo e a próxima manda o alerta', async () => {
		const { source } = await seed(env.DB);
		const bot = telegram();
		await checkSource(env.DB, source.id, NOW, deps(page(), bot.notify));

		bot.setFail(true);
		const falhou = await checkSource(env.DB, source.id, NOW + HOUR, deps(pixAt('R$ 249,30'), bot.notify));
		expect(falhou).toMatchObject({
			outcome: 'ok',
			snapshotRecorded: false,
			alerts: { types: ['price_drop'], error: 'o Telegram não respondeu em 10000 ms' },
			notifyAttempts: 1,
			// Volta em 2 min, em vez dos 10 min do estoque baixo.
			nextCheckAt: NOW + HOUR + 2 * MINUTE,
		});
		expect(await getSource(env.DB, source.id)).toMatchObject({
			pixPriceCents: 28254,
			lastCheckedAt: NOW + HOUR,
			lastOutcome: 'ok',
			notifyAttempts: 1,
			nextCheckAt: NOW + HOUR + 2 * MINUTE,
		});
		expect((await getLatestSnapshot(env.DB, source.id))?.checkedAt).toBe(NOW);

		bot.setFail(false);
		const report = await checkSource(env.DB, source.id, NOW + HOUR + 2 * MINUTE, deps(pixAt('R$ 249,30'), bot.notify));
		expect(report.alerts).toEqual({ types: ['price_drop'] });
		expect(report.notifyAttempts).toBeUndefined();
		expect(await getSource(env.DB, source.id)).toMatchObject({ pixPriceCents: 24930, notifyAttempts: 0 });
	});

	it('com o Telegram fora, a espera dobra até a checagem normal', async () => {
		const { source } = await seed(env.DB);
		const bot = telegram();
		await checkSource(env.DB, source.id, NOW, deps(page(), bot.notify));

		bot.setFail(true);
		let at = NOW + HOUR;
		const waits: number[] = [];
		for (let i = 0; i < 6; i++) {
			const report = await checkSource(env.DB, source.id, at, deps(pixAt('R$ 249,30'), bot.notify));
			waits.push(report.nextCheckAt - at);
			at = report.nextCheckAt;
		}
		// Estoque baixo: a checagem normal é em 10 min, e a espera nunca passa dela.
		expect(waits).toEqual([2, 4, 8, 10, 10, 10].map((m) => m * MINUTE));
		expect((await getSource(env.DB, source.id))?.notifyAttempts).toBe(6);
		expect(bot.sent).toEqual([]);
	});

	it('no limite de envio do Telegram, espera o que ele pediu', async () => {
		const { source } = await seed(env.DB);
		const bot = telegram();
		await checkSource(env.DB, source.id, NOW, deps(page(), bot.notify));

		const limited: Notifier = async () => {
			throw new TelegramError('o Telegram recusou a mensagem (HTTP 429): Too Many Requests: retry after 300', 429, 5 * MINUTE);
		};
		const report = await checkSource(env.DB, source.id, NOW + HOUR, deps(pixAt('R$ 249,30'), limited));
		expect(report.alerts).toMatchObject({ types: ['price_drop'], retryAfterMs: 5 * MINUTE });
		expect(report.nextCheckAt).toBe(NOW + HOUR + 5 * MINUTE);
	});

	it('reposição com a última unidade: uma mensagem só', async () => {
		const { source } = await seed(env.DB);
		const bot = telegram();
		await checkSource(env.DB, source.id, NOW, deps(page(), bot.notify));
		// Simula que o 42 estava esgotado na checagem anterior.
		await env.DB.prepare('UPDATE sources SET available = 0, stock = 0 WHERE id = ?').bind(source.id).run();
		await env.DB.prepare("UPDATE alerts SET cleared_at = ? WHERE type = 'low_stock'").bind(NOW).run();

		const report = await checkSource(env.DB, source.id, NOW + HOUR, deps(page(), bot.notify));
		expect(report.alerts).toEqual({ types: ['restock', 'low_stock'] });
		expect(bot.sent).toHaveLength(1);
		expect(bot.sent[0].html.split('\n').slice(1, 3)).toEqual(['Voltou ao estoque', 'Últimas 2 unidades']);
	});

	it('preço-alvo: avisa já na primeira checagem e não repete', async () => {
		const { source, product } = await seed(env.DB);
		await env.DB.prepare('UPDATE products SET target_price_cents = 29000 WHERE id = ?').bind(product.id).run();
		const bot = telegram();

		expect((await checkSource(env.DB, source.id, NOW, deps(page(), bot.notify))).alerts).toEqual({ types: ['target_price'] });
		expect(bot.sent[0].html).toContain('Chegou no preço-alvo de R$ 290,00');
		expect((await checkSource(env.DB, source.id, NOW + HOUR, deps(page(), bot.notify))).alerts).toBeUndefined();
		expect(await getActiveAlert(env.DB, { subjectType: 'source', subjectId: source.id, type: 'target_price' })).toMatchObject({
			value: '28254',
		});
	});

	it('sem notify, a checagem não avalia alertas', async () => {
		const { source } = await seed(env.DB);
		await checkSource(env.DB, source.id, NOW, { fetcher: page(), random: () => 0.5 });
		expect(await listActiveAlertTypes(env.DB, 'source', source.id)).toEqual(new Set());
	});
});

describe('alerta de fonte com problema', () => {
	it('sai na terceira falha seguida, não repete e encerra quando a fonte volta', async () => {
		const { source } = await seed(env.DB);
		const bot = telegram();
		const fora = deps(page({ status: 503 }), bot.notify);

		expect((await checkSource(env.DB, source.id, NOW, fora)).alerts).toBeUndefined();
		expect((await checkSource(env.DB, source.id, NOW + HOUR, fora)).alerts).toBeUndefined();
		expect((await checkSource(env.DB, source.id, NOW + 2 * HOUR, fora)).alerts).toEqual({ types: ['source_failing'] });
		expect(bot.sent[0].html).toContain('3 falhas seguidas. Erro de rede (HTTP 503).');
		expect((await checkSource(env.DB, source.id, NOW + 3 * HOUR, fora)).alerts).toBeUndefined();
		expect(bot.sent).toHaveLength(1);

		await checkSource(env.DB, source.id, NOW + 4 * HOUR, deps(page(), bot.notify));
		expect(await getActiveAlert(env.DB, { subjectType: 'source', subjectId: source.id, type: 'source_failing' })).toBeNull();
		expect(bot.sent).toHaveLength(1);
	});

	it('se o Telegram falhar, a falha seguinte tenta de novo', async () => {
		const { source } = await seed(env.DB);
		await env.DB.prepare('UPDATE sources SET fail_count = 2 WHERE id = ?').bind(source.id).run();
		const bot = telegram();
		const fora = deps(page({ status: 503 }), bot.notify);

		bot.setFail(true);
		expect((await checkSource(env.DB, source.id, NOW, fora)).alerts).toMatchObject({
			types: ['source_failing'],
			error: expect.any(String),
		});
		bot.setFail(false);
		expect((await checkSource(env.DB, source.id, NOW + HOUR, fora)).alerts).toEqual({ types: ['source_failing'] });
		expect(bot.sent[0].html).toContain('4 falhas seguidas.');
	});

	it('bloqueio de robô só avisa na sexta falha seguida', async () => {
		const { source } = await seed(env.DB);
		const bot = telegram();
		const bloqueado = deps(page({ status: 429, html: '' }), bot.notify);

		for (let i = 0; i < 5; i++) {
			expect((await checkSource(env.DB, source.id, NOW + i * HOUR, bloqueado)).alerts).toBeUndefined();
		}
		expect((await checkSource(env.DB, source.id, NOW + 5 * HOUR, bloqueado)).alerts).toEqual({ types: ['source_failing'] });
		expect(bot.sent[0].html).toContain('6 falhas seguidas. A loja bloqueou o robô');
	});

	it('suspeita de loja fechada não conta', async () => {
		const { source } = await seed(env.DB);
		await env.DB.prepare('UPDATE sources SET fail_count = 5 WHERE id = ?').bind(source.id).run();
		const bot = telegram();
		const senha = page({ finalUrl: 'https://www.loja-exemplo.com.br/senha', html: '<title>Acesso restrito</title>' });
		expect((await checkSource(env.DB, source.id, NOW, deps(senha, bot.notify))).alerts).toBeUndefined();
		expect(bot.sent).toEqual([]);
	});
});

describe('tamanho sumido', () => {
	/** A fonte vigia um tamanho que a fixture não tem (ela vai do 36 ao 54). */
	async function seedMissing() {
		const seeded = await seed(env.DB);
		await env.DB.prepare(`UPDATE sources SET size_label = 'XGG' WHERE id = ?`).bind(seeded.source.id).run();
		return seeded;
	}

	it('conta desde a primeira checagem sem ele e avisa uma vez com 2 dias, com os tamanhos da página', async () => {
		const { source } = await seedMissing();
		const bot = telegram();
		const first = await checkSource(env.DB, source.id, NOW, deps(page(), bot.notify));
		expect(first.missingSizes).toEqual(['XGG']);
		await checkSource(env.DB, source.id, NOW + DAY, deps(page(), bot.notify));
		expect(bot.sent).toEqual([]);
		expect((await getSource(env.DB, source.id))?.sizeMissingSince).toBe(NOW);

		const report = await checkSource(env.DB, source.id, NOW + 2 * DAY, deps(page(), bot.notify));
		expect(report.alerts).toEqual({ types: ['size_missing'] });
		expect(bot.sent).toHaveLength(1);
		expect(bot.sent[0].html).toContain('O tamanho XGG sumiu da página em 30/11 às 09:00');
		const labels = ['36', '38', '40', '42', '44', '46', '48', '50', '52', '54'];
		expect(bot.sent[0].buttons?.slice(1).flat()).toEqual([
			...labels.map((label) => ({ text: label, callbackData: `size:${source.id}:${label}` })),
			{ text: 'Manter', callbackData: `keep:${source.id}` },
		]);
		expect((await getActiveAlert(env.DB, { subjectType: 'source', subjectId: source.id, type: 'size_missing' }))?.value).toBe('XGG');

		await checkSource(env.DB, source.id, NOW + 5 * DAY, deps(page(), bot.notify));
		expect(bot.sent).toHaveLength(1);
	});

	it('o tamanho volta à página: encerra o aviso em silêncio e zera a contagem', async () => {
		const { source } = await seedMissing();
		const bot = telegram();
		await checkSource(env.DB, source.id, NOW, deps(page(), bot.notify));
		await checkSource(env.DB, source.id, NOW + 2 * DAY, deps(page(), bot.notify));
		expect(bot.sent).toHaveLength(1);

		const back = page({ html: parcial.replaceAll('"54"', '"XGG"') });
		const report = await checkSource(env.DB, source.id, NOW + 3 * DAY, deps(back, bot.notify));
		expect(report.missingSizes).toBeUndefined();
		expect(await getSource(env.DB, source.id)).toMatchObject({ sizeMissingSince: null });
		expect(await listActiveAlertTypes(env.DB, 'source', source.id)).toEqual(new Set());
	});

	it('se o Telegram falhar, a contagem continua da primeira vez que o tamanho sumiu', async () => {
		const { source } = await seedMissing();
		const bot = telegram();
		await checkSource(env.DB, source.id, NOW, deps(page(), bot.notify));
		bot.setFail(true);
		const failed = await checkSource(env.DB, source.id, NOW + 2 * DAY, deps(page(), bot.notify));
		expect(failed.alerts).toMatchObject({ types: ['size_missing'], error: 'o Telegram não respondeu em 10000 ms' });
		expect((await getSource(env.DB, source.id))?.sizeMissingSince).toBe(NOW);

		bot.setFail(false);
		await checkSource(env.DB, source.id, failed.nextCheckAt, deps(page(), bot.notify));
		expect(bot.sent).toHaveLength(1);
		expect(bot.sent[0].html).toContain('sumiu da página em 30/11 às 09:00');
	});
});
