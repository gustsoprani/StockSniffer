import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { checkSource } from '../../src/check/check-source';
import type { CheckDeps } from '../../src/check/deps';
import { sendLongBlockedAlerts } from '../../src/alerts/send';
import { getActiveAlert, listActiveAlertTypes } from '../../src/db/alerts';
import { listProducts, setProductActive } from '../../src/db/products';
import { getLatestSnapshot } from '../../src/db/snapshots';
import { getSource, listDueSources, listSourcesWithStore } from '../../src/db/sources';
import { getStore } from '../../src/db/stores';
import { FetchError, type PageFetcher } from '../../src/fetcher';
import { assessChecks } from '../../src/report/health';
import type { FetchedPage } from '../../src/stores/types';
import { type Notifier, TelegramError, type TelegramMessage } from '../../src/telegram/client';
import { NOW, createSource, seed } from '../db/helpers';
import partial from '../fixtures/uoou-produto-parcial.html?raw';

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** A fixture: tamanho 42 com 2 unidades, cartão R$ 200,00, Pix R$ 190,00 e "De" R$ 235,30. */
function page(overrides: Partial<FetchedPage> = {}): PageFetcher {
	return async (url) => ({ requestedUrl: url, finalUrl: url, status: 200, headers: new Headers(), html: partial, ...overrides });
}

const pixAt = (text: string) => page({ html: partial.replaceAll('R$ 190,00', text) });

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
		const report = await checkSource(env.DB, source.id, NOW + HOUR, deps(pixAt('R$ 167,20'), bot.notify));

		expect(report.alerts).toEqual({ types: ['price_drop'] });
		expect(bot.sent).toHaveLength(1);
		expect(bot.sent[0].html).toContain(
			'O preço no Pix caiu 12% em relação à referência: de R$ 190,00 para R$ 167,20, o menor desde o início do monitoramento',
		);
		expect(bot.sent[0].buttons).toEqual([
			[
				{ text: 'Abrir na loja', url: source.url },
				{ text: 'Pausar', callbackData: `pause:${source.productId}` },
			],
		]);
		expect(bot.sent[0].photoUrl).toBe(
			'https://adaptive-images.uooucdn.com.br/tr:w-1100,h-1594,c-at_max,pr-true,q-90/a00001-teste00001/pv/00/00/00/00000000000000000000000001.jpg',
		);
		expect((await getSource(env.DB, source.id))?.pixPriceCents).toBe(16720);
		expect((await getLatestSnapshot(env.DB, source.id))?.pixPriceCents).toBe(16720);
	});

	it('se o Telegram falhar, a checagem não grava o estado novo e a próxima manda o alerta', async () => {
		const { source } = await seed(env.DB);
		const bot = telegram();
		await checkSource(env.DB, source.id, NOW, deps(page(), bot.notify));

		bot.setFail(true);
		const unsent = await checkSource(env.DB, source.id, NOW + HOUR, deps(pixAt('R$ 167,20'), bot.notify));
		expect(unsent).toMatchObject({
			outcome: 'ok',
			snapshotRecorded: false,
			alerts: { types: ['price_drop'], error: 'o Telegram não respondeu em 10000 ms' },
			notifyAttempts: 1,
			// Volta em 2 min, em vez dos 10 min do estoque baixo.
			nextCheckAt: NOW + HOUR + 2 * MINUTE,
		});
		expect(await getSource(env.DB, source.id)).toMatchObject({
			pixPriceCents: 19000,
			// A âncora também fica: a próxima checagem compara com o mesmo preço.
			anchorPixCents: 19000,
			lastCheckedAt: NOW + HOUR,
			lastOutcome: 'ok',
			notifyAttempts: 1,
			nextCheckAt: NOW + HOUR + 2 * MINUTE,
		});
		expect((await getLatestSnapshot(env.DB, source.id))?.checkedAt).toBe(NOW);

		bot.setFail(false);
		const report = await checkSource(env.DB, source.id, NOW + HOUR + 2 * MINUTE, deps(pixAt('R$ 167,20'), bot.notify));
		expect(report.alerts).toEqual({ types: ['price_drop'] });
		expect(report.notifyAttempts).toBeUndefined();
		expect(await getSource(env.DB, source.id)).toMatchObject({ pixPriceCents: 16720, anchorPixCents: 16720, notifyAttempts: 0 });
	});

	it('a queda aos poucos soma até 3% do último aviso; a subida sem mensagem não conta', async () => {
		const { source } = await seed(env.DB);
		const bot = telegram();
		await checkSource(env.DB, source.id, NOW, deps(page(), bot.notify));
		expect(await getSource(env.DB, source.id)).toMatchObject({ anchorPixCents: 19000, anchorCardCents: 20000 });

		// 190,00 para 187,00 e 184,70: 1,6% e 1,2% de um passo para o outro, 2,8% da âncora.
		await checkSource(env.DB, source.id, NOW + HOUR, deps(pixAt('R$ 187,00'), bot.notify));
		await checkSource(env.DB, source.id, NOW + 2 * HOUR, deps(pixAt('R$ 184,70'), bot.notify));
		expect(bot.sent).toEqual([]);
		// 183,60: 3,4% abaixo da âncora.
		await checkSource(env.DB, source.id, NOW + 3 * HOUR, deps(pixAt('R$ 183,60'), bot.notify));
		expect(bot.sent[0].html).toContain('O preço no Pix caiu 3% em relação à referência: de R$ 190,00 para R$ 183,60');
		expect(bot.sent[0].html).toContain('Em promoção: de R$ 235,30 por R$ 200,00 no cartão');
		expect(await getSource(env.DB, source.id)).toMatchObject({ anchorPixCents: 18360 });

		// Sobe e volta: nada, a âncora segue no último aviso.
		await checkSource(env.DB, source.id, NOW + 4 * HOUR, deps(pixAt('R$ 195,00'), bot.notify));
		await checkSource(env.DB, source.id, NOW + 5 * HOUR, deps(pixAt('R$ 183,60'), bot.notify));
		expect(bot.sent).toHaveLength(1);
		expect(await getSource(env.DB, source.id)).toMatchObject({ anchorPixCents: 18360 });
	});

	it('só o "De" mudar não avisa', async () => {
		const { source } = await seed(env.DB);
		const bot = telegram();
		await checkSource(env.DB, source.id, NOW, deps(page(), bot.notify));
		const report = await checkSource(
			env.DB,
			source.id,
			NOW + HOUR,
			deps(page({ html: partial.replaceAll('R$ 235,30', 'R$ 270,00') }), bot.notify),
		);
		expect(report.alerts).toBeUndefined();
		expect(bot.sent).toEqual([]);
	});

	it('com o Telegram fora, a espera dobra até a checagem normal', async () => {
		const { source } = await seed(env.DB);
		const bot = telegram();
		await checkSource(env.DB, source.id, NOW, deps(page(), bot.notify));

		bot.setFail(true);
		let at = NOW + HOUR;
		const waits: number[] = [];
		for (let i = 0; i < 6; i++) {
			const report = await checkSource(env.DB, source.id, at, deps(pixAt('R$ 167,20'), bot.notify));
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
		const report = await checkSource(env.DB, source.id, NOW + HOUR, deps(pixAt('R$ 167,20'), limited));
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
		await env.DB.prepare('UPDATE products SET target_price_cents = 19500 WHERE id = ?').bind(product.id).run();
		const bot = telegram();

		expect((await checkSource(env.DB, source.id, NOW, deps(page(), bot.notify))).alerts).toEqual({ types: ['target_price'] });
		expect(bot.sent[0].html).toContain('Chegou no preço-alvo de R$ 195,00');
		expect((await checkSource(env.DB, source.id, NOW + HOUR, deps(page(), bot.notify))).alerts).toBeUndefined();
		expect(await getActiveAlert(env.DB, { subjectType: 'source', subjectId: source.id, type: 'target_price' })).toMatchObject({
			value: '19000',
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
		const down = deps(page({ status: 503 }), bot.notify);

		expect((await checkSource(env.DB, source.id, NOW, down)).alerts).toBeUndefined();
		expect((await checkSource(env.DB, source.id, NOW + HOUR, down)).alerts).toBeUndefined();
		expect((await checkSource(env.DB, source.id, NOW + 2 * HOUR, down)).alerts).toEqual({ types: ['source_failing'] });
		expect(bot.sent[0].html).toContain('3 falhas seguidas. Erro de rede (HTTP 503).');
		expect((await checkSource(env.DB, source.id, NOW + 3 * HOUR, down)).alerts).toBeUndefined();
		expect(bot.sent).toHaveLength(1);

		await checkSource(env.DB, source.id, NOW + 4 * HOUR, deps(page(), bot.notify));
		expect(await getActiveAlert(env.DB, { subjectType: 'source', subjectId: source.id, type: 'source_failing' })).toBeNull();
		expect(bot.sent).toHaveLength(1);
	});

	it('se o Telegram falhar, a falha seguinte tenta de novo', async () => {
		const { source } = await seed(env.DB);
		await env.DB.prepare('UPDATE sources SET fail_count = 2 WHERE id = ?').bind(source.id).run();
		const bot = telegram();
		const down = deps(page({ status: 503 }), bot.notify);

		bot.setFail(true);
		expect((await checkSource(env.DB, source.id, NOW, down)).alerts).toMatchObject({
			types: ['source_failing'],
			error: expect.any(String),
		});
		bot.setFail(false);
		expect((await checkSource(env.DB, source.id, NOW + HOUR, down)).alerts).toEqual({ types: ['source_failing'] });
		expect(bot.sent[0].html).toContain('4 falhas seguidas.');
	});

	it('suspeita de loja fechada não conta', async () => {
		const { source } = await seed(env.DB);
		await env.DB.prepare('UPDATE sources SET fail_count = 5 WHERE id = ?').bind(source.id).run();
		const bot = telegram();
		const passwordPage = page({ finalUrl: 'https://www.loja-exemplo.com.br/senha', html: '<title>Acesso restrito</title>' });
		expect((await checkSource(env.DB, source.id, NOW, deps(passwordPage, bot.notify))).alerts).toBeUndefined();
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

		const back = page({ html: partial.replaceAll('"54"', '"XGG"') });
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

describe('leitura que não bate com a anterior', () => {
	const NUMBERS = ['36', '38', '40', '42', '44', '46', '48', '50', '52', '54'];
	const LETTERS = ['PP', 'P', 'M', 'G', 'GG', 'XG', 'XGG', 'G1', 'G2', 'G3'];

	/** A fixture com a grade em letras. Com `newIds`, os tamanhos com estoque (42 e 48) também mudam de id. */
	function letters({ newIds }: { newIds: boolean }): PageFetcher {
		let html = NUMBERS.reduce((h, n, i) => h.replaceAll(`"value":"${n}"`, `"value":"${LETTERS[i]}"`), partial);
		if (newIds) html = html.replaceAll('9000005', '9000905').replaceAll('9000008', '9000908');
		return page({ html });
	}

	it('não avisa nem grava; na 3ª seguida vira a base, com o aviso e os botões de tamanho', async () => {
		const { source } = await seed(env.DB);
		const bot = telegram();
		await checkSource(env.DB, source.id, NOW, deps(page(), bot.notify));
		const other = letters({ newIds: true });

		const first = await checkSource(env.DB, source.id, NOW + HOUR, deps(other, bot.notify));
		expect(first).toMatchObject({ outcome: 'suspect', snapshotRecorded: false, nextCheckAt: NOW + HOUR + 15 * MINUTE });
		expect(first.error?.message).toBe(`nenhum tamanho em comum (antes: ${NUMBERS.join(', ')}; agora: ${LETTERS.join(', ')})`);
		// A página abriu: a leitura suspeita não conta como falha.
		expect(await getSource(env.DB, source.id)).toMatchObject({ suspectCount: 1, failCount: 0, lastOutcome: 'suspect', stock: 2 });

		const second = await checkSource(env.DB, source.id, first.nextCheckAt, deps(other, bot.notify));
		expect(second).toMatchObject({ outcome: 'suspect', nextCheckAt: first.nextCheckAt + 30 * MINUTE });
		expect(bot.sent).toEqual([]);

		const third = await checkSource(env.DB, source.id, second.nextCheckAt, deps(other, bot.notify));
		expect(third).toMatchObject({
			outcome: 'ok',
			newBaseline: true,
			snapshotRecorded: true,
			missingSizes: ['42'],
			alerts: { types: ['new_baseline', 'size_missing'] },
		});
		expect(bot.sent).toHaveLength(1);
		expect(bot.sent[0].html).toContain('Em 3 checagens seguidas, a leitura da página não bateu com a anterior: nenhum tamanho em comum');
		expect(bot.sent[0].html).toContain('O tamanho 42 sumiu da página');
		expect(bot.sent[0].buttons?.at(-1)).toEqual([{ text: 'Manter', callbackData: `keep:${source.id}` }]);
		expect(await getSource(env.DB, source.id)).toMatchObject({
			suspectCount: 0,
			failCount: 0,
			lastOutcome: 'ok',
			available: false,
			sizeMissingSince: second.nextCheckAt,
		});
		expect((await getLatestSnapshot(env.DB, source.id))?.sizes.map((s) => s.label)).toEqual(LETTERS);
		expect(await listActiveAlertTypes(env.DB, 'source', source.id)).toEqual(new Set(['size_missing']));

		// Daqui em diante, a grade nova é a referência.
		const fourth = await checkSource(env.DB, source.id, third.nextCheckAt, deps(other, bot.notify));
		expect(fourth.outcome).toBe('ok');
		expect(bot.sent).toHaveLength(1);
	});

	it('rótulos trocados com os mesmos ids: é a loja renomeando, segue como tamanho sumido', async () => {
		const { source } = await seed(env.DB);
		const bot = telegram();
		await checkSource(env.DB, source.id, NOW, deps(page(), bot.notify));

		const report = await checkSource(env.DB, source.id, NOW + HOUR, deps(letters({ newIds: false }), bot.notify));
		expect(report).toMatchObject({ outcome: 'ok', missingSizes: ['42'] });
		expect(report.newBaseline).toBeUndefined();
		expect((await getSource(env.DB, source.id))?.sizeMissingSince).toBe(NOW + HOUR);
	});

	it('outra falha no meio não zera a contagem das leituras', async () => {
		const { source } = await seed(env.DB);
		const bot = telegram();
		await checkSource(env.DB, source.id, NOW, deps(page(), bot.notify));
		const other = letters({ newIds: true });

		await checkSource(env.DB, source.id, NOW + HOUR, deps(other, bot.notify));
		const failed = await checkSource(env.DB, source.id, NOW + 2 * HOUR, deps(page({ status: 503 }), bot.notify));
		// Grade sem tamanho em comum: ler de novo logo não adianta, e a falha espera o tempo dela.
		expect(failed.nextCheckAt).toBe(NOW + 2 * HOUR + 15 * MINUTE);
		expect(await getSource(env.DB, source.id)).toMatchObject({ suspectCount: 1, failCount: 1, lastOutcome: 'network_error' });

		expect((await checkSource(env.DB, source.id, NOW + 3 * HOUR, deps(other, bot.notify))).outcome).toBe('suspect');
		expect(await getSource(env.DB, source.id)).toMatchObject({ suspectCount: 2, failCount: 0 });
	});

	it('a leitura suspeita interrompe as falhas seguidas: 503, 503, suspeita e 503 não viram "3 falhas"', async () => {
		const { source } = await seed(env.DB);
		const bot = telegram();
		await checkSource(env.DB, source.id, NOW, deps(page(), bot.notify));
		const visits = [page({ status: 503 }), page({ status: 503 }), letters({ newIds: true }), page({ status: 503 })];
		for (const [i, fetcher] of visits.entries()) await checkSource(env.DB, source.id, NOW + (i + 1) * HOUR, deps(fetcher, bot.notify));
		expect(await getSource(env.DB, source.id)).toMatchObject({ failCount: 1, suspectCount: 1 });
		expect(bot.sent).toEqual([]);
	});

	describe('os mesmos tamanhos com outros ids', () => {
		/** O 40 na fixture, esgotado. */
		const SOLD_OUT_40 = '"value":"40","color_hexa":"#000000","image":null,"type":"size","sort":90,"variants":[]';

		/** A fixture com ids novos nos tamanhos com estoque, 42 e 48. `suffix` muda os ids a cada chamada. */
		const recreated = (suffix: string, html = partial) =>
			page({ html: html.replaceAll('9000005', `90001${suffix}`).replaceAll('9000008', `90002${suffix}`) });

		it('a segunda leitura vem em 2 a 3 min e, com os mesmos ids, já vira a base', async () => {
			const { source } = await seed(env.DB);
			const bot = telegram();
			await checkSource(env.DB, source.id, NOW, deps(page(), bot.notify));

			const first = await checkSource(env.DB, source.id, NOW + HOUR, deps(recreated('01'), bot.notify));
			expect(first).toMatchObject({ outcome: 'suspect', snapshotRecorded: false, nextCheckAt: NOW + HOUR + 2.5 * MINUTE });
			expect(bot.sent).toEqual([]);

			const second = await checkSource(env.DB, source.id, first.nextCheckAt, deps(recreated('01'), bot.notify));
			expect(second).toMatchObject({ outcome: 'ok', newBaseline: true, snapshotRecorded: true, alerts: { types: ['new_baseline'] } });
			expect(bot.sent[0].html).toContain('Os tamanhos da página têm os mesmos nomes, mas outros ids na loja.');
			expect(await getSource(env.DB, source.id)).toMatchObject({ suspectCount: 0, failCount: 0, lastError: null });

			// Daqui em diante, os ids novos são a referência.
			expect((await checkSource(env.DB, source.id, second.nextCheckAt, deps(recreated('01'), bot.notify))).outcome).toBe('ok');
			expect(bot.sent).toHaveLength(1);
		});

		it('reposição: a mensagem abre com "Voltou ao estoque", mesmo com o Telegram falhando na primeira vez', async () => {
			const { source } = await seed(env.DB);
			// Vigia dois tamanhos: o 42 já estava disponível, e o 40 volta com a grade recadastrada.
			await env.DB.prepare(`UPDATE sources SET size_label = '40|42' WHERE id = ?`).bind(source.id).run();
			const bot = telegram();
			await checkSource(env.DB, source.id, NOW, deps(page(), bot.notify));
			const back = partial.replace(SOLD_OUT_40, SOLD_OUT_40.replace('"variants":[]', '"variants":[9000005]'));
			expect(back).not.toBe(partial);

			const first = await checkSource(env.DB, source.id, NOW + HOUR, deps(recreated('01', back), bot.notify));
			bot.setFail(true);
			const failed = await checkSource(env.DB, source.id, first.nextCheckAt, deps(recreated('01', back), bot.notify));
			expect(failed).toMatchObject({ outcome: 'ok', notifyAttempts: 1, snapshotRecorded: false });
			bot.setFail(false);
			const sent = await checkSource(env.DB, source.id, failed.nextCheckAt, deps(recreated('01', back), bot.notify));
			expect(sent.alerts?.types).toEqual(['restock', 'new_baseline']);
			expect(bot.sent).toHaveLength(1);
			expect(bot.sent[0].html.split('\n')[1]).toBe('Voltou ao estoque: 40');
		});

		describe('uma falha entre as duas leituras não joga fora a primeira', () => {
			const down = page({ status: 503 });
			const blocked = page({ status: 429, html: '' });
			/** Sem variação no sorteio, a segunda leitura fica marcada para 2,5 min depois. */
			it.each([
				['sem falha', [], 2.5],
				['um 503', [down], 5],
				['dois 503', [down, down], 35],
				['um 429', [blocked], 32.5],
			])('%s: vale %s min depois da primeira leitura', async (_, failures, minutes) => {
				const { source } = await seed(env.DB);
				const bot = telegram();
				await checkSource(env.DB, source.id, NOW, deps(page(), bot.notify));

				const start = NOW + HOUR;
				let at = start;
				for (const fetcher of [recreated('01'), ...failures]) {
					at = (await checkSource(env.DB, source.id, at, deps(fetcher, bot.notify))).nextCheckAt;
				}
				expect(await checkSource(env.DB, source.id, at, deps(recreated('01'), bot.notify))).toMatchObject({
					outcome: 'ok',
					newBaseline: true,
				});
				expect((at - start) / MINUTE).toBe(minutes);
				expect(bot.sent).toHaveLength(1);
				expect(await getSource(env.DB, source.id)).toMatchObject({ suspectCount: 0, suspectVariantIds: null });
			});

			it('com outros ids depois da falha, a leitura não vale', async () => {
				const { source } = await seed(env.DB);
				const bot = telegram();
				await checkSource(env.DB, source.id, NOW, deps(page(), bot.notify));
				await checkSource(env.DB, source.id, NOW + HOUR, deps(recreated('01'), bot.notify));
				await checkSource(env.DB, source.id, NOW + 2 * HOUR, deps(down, bot.notify));
				expect((await checkSource(env.DB, source.id, NOW + 3 * HOUR, deps(recreated('02'), bot.notify))).outcome).toBe('suspect');
			});

			it('os ids não sobram depois que a página volta ao que era', async () => {
				const { source } = await seed(env.DB);
				const bot = telegram();
				const visits = [page(), recreated('01'), page()];
				for (const [i, fetcher] of visits.entries()) await checkSource(env.DB, source.id, NOW + i * HOUR, deps(fetcher, bot.notify));
				expect(await getSource(env.DB, source.id)).toMatchObject({ suspectCount: 0, suspectVariantIds: null });
				// Os mesmos ids, horas depois, são uma leitura nova, que espera a segunda.
				expect((await checkSource(env.DB, source.id, NOW + 5 * HOUR, deps(recreated('01'), bot.notify))).outcome).toBe('suspect');
			});
		});

		it('página que troca de id a cada leitura: sem visita a mais, e só a 3ª seguida vale', async () => {
			const { source } = await seed(env.DB);
			const bot = telegram();
			await checkSource(env.DB, source.id, NOW, deps(page(), bot.notify));

			const first = await checkSource(env.DB, source.id, NOW + HOUR, deps(recreated('01'), bot.notify));
			const second = await checkSource(env.DB, source.id, first.nextCheckAt, deps(recreated('02'), bot.notify));
			expect(second).toMatchObject({ outcome: 'suspect', nextCheckAt: first.nextCheckAt + 30 * MINUTE });
			const third = await checkSource(env.DB, source.id, second.nextCheckAt, deps(recreated('03'), bot.notify));
			expect(third).toMatchObject({ outcome: 'ok', newBaseline: true });
			expect(bot.sent).toHaveLength(1);
		});
	});
});

describe('salto de valor', () => {
	const allSoldOut = page({
		html: partial.replaceAll('"variants":[9000005]', '"variants":[]').replaceAll('"variants":[9000008]', '"variants":[]'),
	});

	it('queda de 50% ou mais: espera a segunda leitura, 2 a 3 min depois, para avisar', async () => {
		const { source } = await seed(env.DB);
		const bot = telegram();
		await checkSource(env.DB, source.id, NOW, deps(page(), bot.notify));

		const first = await checkSource(env.DB, source.id, NOW + HOUR, deps(pixAt('R$ 66,90'), bot.notify));
		expect(first).toMatchObject({
			outcome: 'ok',
			snapshotRecorded: false,
			nextCheckAt: NOW + HOUR + 2.5 * MINUTE,
			jump: { type: 'price_drop', confirmed: false },
		});
		expect(first.alerts).toBeUndefined();
		expect(bot.sent).toEqual([]);
		expect(await getSource(env.DB, source.id)).toMatchObject({ pixPriceCents: 19000, jumpSeenAt: NOW + HOUR, lastCheckedAt: NOW + HOUR });

		const second = await checkSource(env.DB, source.id, first.nextCheckAt, deps(pixAt('R$ 66,90'), bot.notify));
		expect(second).toMatchObject({
			jump: { type: 'price_drop', confirmed: true },
			alerts: { types: ['price_drop'] },
			snapshotRecorded: true,
		});
		expect(bot.sent[0].html).toContain('O preço no Pix caiu 65% em relação à referência: de R$ 190,00 para R$ 66,90');
		expect(await getSource(env.DB, source.id)).toMatchObject({ pixPriceCents: 6690, jumpSeenAt: null });
	});

	it('a rede falha bem na segunda leitura: ela volta logo, uma vez só', async () => {
		const { source } = await seed(env.DB);
		const bot = telegram();
		await checkSource(env.DB, source.id, NOW, deps(page(), bot.notify));
		const first = await checkSource(env.DB, source.id, NOW + HOUR, deps(pixAt('R$ 66,90'), bot.notify));

		const failed = await checkSource(env.DB, source.id, first.nextCheckAt, deps(page({ status: 503 }), bot.notify));
		expect(failed.nextCheckAt).toBe(first.nextCheckAt + 2.5 * MINUTE);
		const again = await checkSource(env.DB, source.id, failed.nextCheckAt, deps(page({ status: 503 }), bot.notify));
		expect(again.nextCheckAt).toBe(failed.nextCheckAt + 30 * MINUTE);
		const second = await checkSource(env.DB, source.id, again.nextCheckAt, deps(pixAt('R$ 66,90'), bot.notify));
		expect(second).toMatchObject({ jump: { type: 'price_drop', confirmed: true }, alerts: { types: ['price_drop'] } });
	});

	it('salto que não se repete fica de fora', async () => {
		const { source } = await seed(env.DB);
		const bot = telegram();
		await checkSource(env.DB, source.id, NOW, deps(page(), bot.notify));
		const first = await checkSource(env.DB, source.id, NOW + HOUR, deps(pixAt('R$ 66,90'), bot.notify));

		const second = await checkSource(env.DB, source.id, first.nextCheckAt, deps(page(), bot.notify));
		expect(second.jump).toBeUndefined();
		expect(bot.sent).toEqual([]);
		expect(await getSource(env.DB, source.id)).toMatchObject({ pixPriceCents: 19000, jumpSeenAt: null });
	});

	it('a peça inteira esgotada também espera a segunda leitura', async () => {
		const { source } = await seed(env.DB);
		const bot = telegram();
		await checkSource(env.DB, source.id, NOW, deps(page(), bot.notify));

		const first = await checkSource(env.DB, source.id, NOW + HOUR, deps(allSoldOut, bot.notify));
		expect(first).toMatchObject({ jump: { type: 'sold_out', confirmed: false }, nextCheckAt: NOW + HOUR + 2.5 * MINUTE });
		expect((await getSource(env.DB, source.id))?.available).toBe(true);

		const second = await checkSource(env.DB, source.id, first.nextCheckAt, deps(allSoldOut, bot.notify));
		expect(second.jump).toEqual({ type: 'sold_out', confirmed: true });
		expect((await getSource(env.DB, source.id))?.available).toBe(false);
		expect(bot.sent).toEqual([]);
	});

	it('se o Telegram falhar depois da confirmação, o reenvio não espera outra segunda leitura', async () => {
		const { source } = await seed(env.DB);
		const bot = telegram();
		await checkSource(env.DB, source.id, NOW, deps(page(), bot.notify));
		const first = await checkSource(env.DB, source.id, NOW + HOUR, deps(pixAt('R$ 66,90'), bot.notify));

		bot.setFail(true);
		const second = await checkSource(env.DB, source.id, first.nextCheckAt, deps(pixAt('R$ 66,90'), bot.notify));
		expect(second).toMatchObject({ alerts: { error: 'o Telegram não respondeu em 10000 ms' }, notifyAttempts: 1 });
		expect((await getSource(env.DB, source.id))?.jumpSeenAt).toBe(NOW + HOUR);

		bot.setFail(false);
		const third = await checkSource(env.DB, source.id, second.nextCheckAt, deps(pixAt('R$ 66,90'), bot.notify));
		expect(third).toMatchObject({ jump: { type: 'price_drop', confirmed: true }, alerts: { types: ['price_drop'] } });
	});

	it('segunda leitura com outro salto não confirma: ela passa a esperar, no intervalo normal', async () => {
		const { source } = await seed(env.DB);
		const bot = telegram();
		await checkSource(env.DB, source.id, NOW, deps(page(), bot.notify));
		const first = await checkSource(env.DB, source.id, NOW + HOUR, deps(pixAt('R$ 66,90'), bot.notify));

		const at = first.nextCheckAt;
		const second = await checkSource(env.DB, source.id, at, deps(pixAt('R$ 49,90'), bot.notify));
		expect(second).toMatchObject({ jump: { type: 'price_drop', confirmed: false }, snapshotRecorded: false });
		// A fixture tem 2 unidades: com estoque baixo, o intervalo normal é de 10 min.
		expect(second.nextCheckAt).toBe(at + 10 * MINUTE);
		expect(bot.sent).toEqual([]);
		expect(await getSource(env.DB, source.id)).toMatchObject({ pixPriceCents: 19000, jumpSeenAt: NOW + HOUR });

		const third = await checkSource(env.DB, source.id, second.nextCheckAt, deps(pixAt('R$ 49,90'), bot.notify));
		expect(third).toMatchObject({ jump: { confirmed: true }, alerts: { types: ['price_drop'] } });
		expect(bot.sent[0].html).toContain('para R$ 49,90');
		expect(await getSource(env.DB, source.id)).toMatchObject({ pixPriceCents: 4990, jumpSeenAt: null, jumpSeenValue: null });
	});

	it('queda de preço seguida de peça esgotada também não confirma', async () => {
		const { source } = await seed(env.DB);
		const bot = telegram();
		await checkSource(env.DB, source.id, NOW, deps(page(), bot.notify));
		const first = await checkSource(env.DB, source.id, NOW + HOUR, deps(pixAt('R$ 66,90'), bot.notify));
		const second = await checkSource(env.DB, source.id, first.nextCheckAt, deps(allSoldOut, bot.notify));
		expect(second.jump).toEqual({ type: 'sold_out', confirmed: false });
		expect((await getSource(env.DB, source.id))?.available).toBe(true);
	});

	it('uma hora sem duas leituras iguais: vale a do momento', async () => {
		const { source } = await seed(env.DB);
		const bot = telegram();
		await checkSource(env.DB, source.id, NOW, deps(page(), bot.notify));
		const start = NOW + HOUR;
		await checkSource(env.DB, source.id, start, deps(pixAt('R$ 66,90'), bot.notify));
		const before = await checkSource(env.DB, source.id, start + HOUR - 1, deps(pixAt('R$ 89,90'), bot.notify));
		expect(before.jump?.confirmed).toBe(false);
		const after = await checkSource(env.DB, source.id, start + HOUR, deps(pixAt('R$ 79,90'), bot.notify));
		expect(after).toMatchObject({ jump: { confirmed: true }, alerts: { types: ['price_drop'] } });
		expect((await getSource(env.DB, source.id))?.pixPriceCents).toBe(7990);
	});

	it('salto que já esperava antes da coluna jump_seen_value pede mais uma leitura', async () => {
		const { source } = await seed(env.DB);
		const bot = telegram();
		await checkSource(env.DB, source.id, NOW, deps(page(), bot.notify));
		const first = await checkSource(env.DB, source.id, NOW + HOUR, deps(pixAt('R$ 66,90'), bot.notify));
		await env.DB.prepare('UPDATE sources SET jump_seen_value = NULL WHERE id = ?').bind(source.id).run();
		const second = await checkSource(env.DB, source.id, first.nextCheckAt, deps(pixAt('R$ 66,90'), bot.notify));
		expect(second.jump?.confirmed).toBe(false);
		const third = await checkSource(env.DB, source.id, second.nextCheckAt, deps(pixAt('R$ 66,90'), bot.notify));
		expect(third.jump?.confirmed).toBe(true);
	});
});

describe('bloqueio por loja', () => {
	const blocked = page({ status: 429, html: '' });

	/** A loja da fixture com duas fontes. */
	async function seedTwo() {
		const seeded = await seed(env.DB);
		const other = await createSource(
			env.DB,
			{ productId: seeded.product.id, storeId: seeded.store.id, url: 'https://www.loja-exemplo.com.br/produto/outra', sizeLabel: '42' },
			NOW,
		);
		return { ...seeded, other };
	}

	it('um bloqueio põe a loja inteira em espera, e a fonte não soma falha', async () => {
		const { store, source, other } = await seedTwo();
		const report = await checkSource(env.DB, source.id, NOW, deps(blocked, telegram().notify));

		// 30 min: a espera começa no intervalo normal do módulo.
		const until = NOW + 30 * MINUTE;
		expect(report).toMatchObject({ outcome: 'blocked', nextCheckAt: until, storeBlock: { streak: 1, until } });
		expect(await getSource(env.DB, source.id)).toMatchObject({ lastOutcome: 'blocked', failCount: 0, nextCheckAt: until });
		expect(await getStore(env.DB, store.id)).toMatchObject({ blockStreak: 1, blockedUntil: until });
		// A outra fonte da loja já venceu, mas espera junto.
		expect(await listDueSources(env.DB, NOW + MINUTE, 10)).toEqual([]);
		expect((await listDueSources(env.DB, until, 10)).map((s) => s.id).sort()).toEqual([source.id, other.id].sort());
	});

	it('qualquer resposta que não seja bloqueio zera a espera; erro de rede não mexe', async () => {
		const { store, source, other } = await seedTwo();
		await checkSource(env.DB, source.id, NOW, deps(blocked, telegram().notify));
		const offline: PageFetcher = async () => {
			throw new FetchError('timeout', 'sem resposta em 15000 ms');
		};

		const telegramOffline = await checkSource(env.DB, other.id, NOW + HOUR, deps(offline, telegram().notify));
		expect(telegramOffline.storeReleased).toBeUndefined();
		expect((await getStore(env.DB, store.id))?.blockStreak).toBe(1);

		const removed = await checkSource(env.DB, other.id, NOW + 2 * HOUR, deps(page({ status: 404, html: '' }), telegram().notify));
		expect(removed).toMatchObject({ outcome: 'product_removed', storeReleased: true });
		expect(await getStore(env.DB, store.id)).toMatchObject({ blockStreak: 0, blockedUntil: null });
	});

	it('a última leitura da loja anda em qualquer resposta que não seja bloqueio nem erro de rede', async () => {
		const { store, source, other } = await seedTwo();
		expect((await getStore(env.DB, store.id))?.lastReadAt).toBeNull();

		await checkSource(env.DB, source.id, NOW, deps(page(), telegram().notify));
		expect((await getStore(env.DB, store.id))?.lastReadAt).toBe(NOW);

		await checkSource(env.DB, other.id, NOW + HOUR, deps(blocked, telegram().notify));
		const offline: PageFetcher = async () => {
			throw new FetchError('timeout', 'sem resposta em 15000 ms');
		};
		await checkSource(env.DB, source.id, NOW + 2 * HOUR, deps(offline, telegram().notify));
		expect((await getStore(env.DB, store.id))?.lastReadAt).toBe(NOW);

		await checkSource(env.DB, other.id, NOW + 3 * HOUR, deps(page({ status: 404, html: '' }), telegram().notify));
		expect((await getStore(env.DB, store.id))?.lastReadAt).toBe(NOW + 3 * HOUR);
	});

	it('o bloqueio não gera aviso na checagem, por mais que se repita; depois de horas, entra na conferência diária', async () => {
		const { store, source, other } = await seedTwo();
		const bot = telegram();
		await checkSource(env.DB, source.id, NOW, deps(page(), bot.notify));
		let at = NOW + HOUR;
		for (let i = 0; i < 8; i++) {
			const report = await checkSource(env.DB, i % 2 === 0 ? source.id : other.id, at, deps(blocked, bot.notify));
			expect(report).toMatchObject({ outcome: 'blocked', storeBlock: { streak: i + 1 } });
			expect(report.alerts).toBeUndefined();
			at = report.nextCheckAt;
		}
		expect(bot.sent).toEqual([]);
		expect(await listActiveAlertTypes(env.DB, 'store', store.id)).toEqual(new Set());

		// Mais de 12 h depois da última leitura, ela aparece na conferência.
		const checks = { products: await listProducts(env.DB), sources: await listSourcesWithStore(env.DB) };
		expect(assessChecks(checks, at)).toEqual([
			{ kind: 'store_unread', storeName: 'Loja Exemplo', lastReadAt: NOW, blocked: true, closed: false },
		]);
	});

	describe('sendLongBlockedAlerts: loja bloqueando há mais de 12 h', () => {
		const send = (bot: ReturnType<typeof telegram>, now: number) => sendLongBlockedAlerts(env.DB, bot.notify, now);

		/** Lida em NOW e, dali em diante, só bloqueio. */
		async function seedBlocked() {
			const seeded = await seedTwo();
			await checkSource(env.DB, seeded.source.id, NOW, deps(page(), telegram().notify));
			await checkSource(env.DB, seeded.source.id, NOW + HOUR, deps(blocked, telegram().notify));
			return seeded;
		}

		it('avisa uma vez, sem som, contando as peças e não os links; e de novo só no episódio seguinte', async () => {
			const { store, source } = await seedBlocked();
			const bot = telegram();
			expect(await send(bot, NOW + 12 * HOUR)).toEqual([]);
			expect(await send(bot, NOW + 12 * HOUR + 1)).toEqual([{ storeId: store.id, alerts: { types: ['store_blocked'] } }]);
			expect(bot.sent).toHaveLength(1);
			expect(bot.sent[0].silent).toBe(true);
			expect(bot.sent[0].html).toContain('Sem leitura desde 30/11 às 09:00. A peça dela está sem vigia.');
			expect(await send(bot, NOW + 13 * HOUR)).toEqual([]);

			const ok = await checkSource(env.DB, source.id, NOW + 14 * HOUR, deps(page(), bot.notify));
			expect(ok.storeReleased).toBe(true);
			expect(await listActiveAlertTypes(env.DB, 'store', store.id)).toEqual(new Set());
			await checkSource(env.DB, source.id, NOW + 15 * HOUR, deps(blocked, bot.notify));
			expect(await send(bot, NOW + 26 * HOUR)).toEqual([]);
			expect(await send(bot, NOW + 27 * HOUR)).toHaveLength(1);
			expect(bot.sent).toHaveLength(2);
		});

		it('o que o Telegram não aceitou é tentado de novo na chamada seguinte', async () => {
			await seedBlocked();
			const bot = telegram();
			bot.setFail(true);
			expect(await send(bot, NOW + 13 * HOUR)).toMatchObject([{ alerts: { error: 'o Telegram não respondeu em 10000 ms' } }]);
			bot.setFail(false);
			expect(await send(bot, NOW + 13 * HOUR + 10 * MINUTE)).toHaveLength(1);
			expect(bot.sent).toHaveLength(1);
		});

		it('loja com erro 503 há horas não está bloqueando: nem mensagem nem alerta aberto', async () => {
			const { store, source } = await seedTwo();
			const bot = telegram();
			await checkSource(env.DB, source.id, NOW, deps(page(), bot.notify));
			for (let hour = 1; hour <= 13; hour++) {
				await checkSource(env.DB, source.id, NOW + hour * HOUR, deps(page({ status: 503 }), telegram().notify));
			}
			expect(await send(bot, NOW + 13 * HOUR)).toEqual([]);
			expect(await listActiveAlertTypes(env.DB, 'store', store.id)).toEqual(new Set());
		});

		it('loja sem peça monitorada fica de fora', async () => {
			const { product } = await seedBlocked();
			await setProductActive(env.DB, product.id, false, NOW);
			expect(await send(telegram(), NOW + 13 * HOUR)).toEqual([]);
		});
	});
});
