import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { checkSource } from '../../src/check/check-source';
import { changeSourceSize, getSource } from '../../src/db/sources';
import type { PageFetcher } from '../../src/fetcher';
import { runDailyReport } from '../../src/report/run';
import type { Notifier } from '../../src/telegram/client';
import { NOW, seed } from '../db/helpers';
import partial from '../fixtures/uoou-produto-parcial.html?raw';

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const WEBHOOK_OK = { url: 'https://example.com/hook', pendingUpdateCount: 0, lastErrorAt: null, lastErrorMessage: null };

/** O 40 na fixture, esgotado. Com a variante do 48, ele volta com 3 unidades. */
const SOLD_OUT_40 = '"value":"40","color_hexa":"#000000","image":null,"type":"size","sort":90,"variants":[]';
const back = partial.replace(SOLD_OUT_40, SOLD_OUT_40.replace('"variants":[]', '"variants":[9000008]'));

/** Vigia o tamanho 40, que volta, com o Telegram fora do ar na hora da reposição. */
async function setup() {
	const { source } = await seed(env.DB);
	await env.DB.prepare("UPDATE sources SET size_label = '40' WHERE id = ?").bind(source.id).run();
	const sent: string[] = [];
	const telegram = { down: false };
	const notify: Notifier = async ({ html }) => {
		if (telegram.down) throw new Error('o Telegram não respondeu em 10000 ms');
		sent.push(html);
	};
	const check = (html: string, at: number, status = 200) => {
		const fetcher: PageFetcher = async (url) => ({ requestedUrl: url, finalUrl: url, status, headers: new Headers(), html });
		return checkSource(env.DB, source.id, at, { fetcher, random: () => 0.5, notify });
	};
	const daily = (at: number) => runDailyReport(env.DB, at, { notify, webhookInfo: async () => WEBHOOK_OK }, { weekly: false });
	const stored = async () => (await getSource(env.DB, source.id))!;

	await check(partial, NOW);
	telegram.down = true;
	const failed = await check(back, NOW + HOUR);
	expect(failed.alerts).toMatchObject({ types: ['restock'], error: expect.any(String) });
	return { source, sent, telegram, check, daily, stored };
}

const HELD = { types: ['restock'], since: NOW + HOUR };

describe('aviso que o Telegram não aceitou', () => {
	it('fica pendente com a hora da primeira falha e sai na tentativa seguinte, sem nada perdido', async () => {
		const { sent, telegram, check, stored } = await setup();
		expect(await stored()).toMatchObject({ pendingAlert: HELD, lostAlert: null });
		await check(back, NOW + HOUR + 2 * MINUTE);
		expect(await stored()).toMatchObject({ pendingAlert: HELD, notifyAttempts: 2 });

		telegram.down = false;
		const report = await check(back, NOW + HOUR + 6 * MINUTE);
		expect(report.lostAlert).toBeUndefined();
		expect(await stored()).toMatchObject({ pendingAlert: null, lostAlert: null, notifyAttempts: 0 });
		expect(sent).toHaveLength(1);
	});

	it('a peça esgota antes de ele sair: a conferência diária conta uma vez, e só apaga depois de a mensagem sair', async () => {
		const { sent, telegram, check, daily, stored } = await setup();
		const report = await check(partial, NOW + HOUR + 2 * MINUTE);
		expect(report.lostAlert).toEqual(HELD);
		expect(await stored()).toMatchObject({ pendingAlert: null, lostAlert: HELD });

		// As checagens seguintes não apagam o registro.
		await check(partial, NOW + 3 * HOUR);
		const at = NOW + 3 * HOUR + MINUTE;
		expect((await daily(at)).error).toBeDefined();
		expect((await stored()).lostAlert).toEqual(HELD);

		telegram.down = false;
		expect((await daily(at)).problems).toEqual([
			{ kind: 'alert_lost', product: { id: 1, name: 'Calça de teste' }, storeName: 'Loja Exemplo', sourceId: 1, alert: HELD },
		]);
		expect(sent).toHaveLength(1);
		expect(sent[0]).toContain('o aviso de 30/11 às 10:00 (reposição) não saiu a tempo');
		expect((await stored()).lostAlert).toBeNull();
		expect((await daily(at)).sent).toBe('none');
	});

	it('com a página fora do ar, continua pendente, e a conferência diz que ele está parado', async () => {
		const { check, daily, stored } = await setup();
		await check('', NOW + HOUR + 2 * MINUTE, 404);
		expect(await stored()).toMatchObject({ pendingAlert: HELD, lostAlert: null });
		expect((await daily(NOW + HOUR + 3 * MINUTE)).problems).toMatchObject([{ kind: 'alert_waiting', alert: HELD, reason: 'failing' }]);
	});

	it('salto de preço esperando a segunda leitura não mexe no pendente', async () => {
		const { check, stored } = await setup();
		const report = await check(back.replaceAll('R$ 190,00', 'R$ 60,00'), NOW + HOUR + 2 * MINUTE);
		expect(report.jump?.confirmed).toBe(false);
		expect(await stored()).toMatchObject({ pendingAlert: HELD, lostAlert: null });
	});

	it('trocar o tamanho apaga o pendente, que era do tamanho antigo', async () => {
		const { source, stored } = await setup();
		await changeSourceSize(env.DB, source, '42', NOW + 2 * HOUR);
		expect((await stored()).pendingAlert).toBeNull();
	});
});
