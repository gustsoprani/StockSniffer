import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { insertSnapshot, getSnapshotsAt } from '../../src/db/snapshots';
import { saveCheckSuccess } from '../../src/db/sources';
import { type DailyDeps, runDailyReport } from '../../src/report/run';
import type { TelegramMessage, WebhookInfo } from '../../src/telegram/client';
import { NOW, seed } from '../db/helpers';
import { DAY, HOUR } from './helpers';

/** NOW (30/11/2026, 12:00 UTC) é uma segunda; o dia seguinte, terça. */
const TUESDAY = NOW + DAY;

const WEBHOOK_OK: WebhookInfo = { url: 'https://example.com/hook', pendingUpdateCount: 0, lastErrorAt: null, lastErrorMessage: null };

function deps(overrides: Partial<DailyDeps> = {}) {
	const sent: TelegramMessage[] = [];
	const value: DailyDeps = {
		notify: async (message) => {
			sent.push(message);
		},
		webhookInfo: async () => WEBHOOK_OK,
		...overrides,
	};
	return { sent, deps: value };
}

const STATE = { priceCents: 20000, pixPriceCents: 19000, listPriceCents: null, available: true, stock: null };

describe('runDailyReport', () => {
	it('na segunda manda o resumo semanal sem som, com a mudança da semana', async () => {
		const { source } = await seed(env.DB);
		await insertSnapshot(env.DB, { sourceId: source.id, checkedAt: NOW - 8 * DAY, ...STATE, sizes: [] });
		await saveCheckSuccess(
			env.DB,
			source.id,
			{ state: { ...STATE, pixPriceCents: 17000 }, nextCheckAt: NOW + HOUR, sizeMissingSince: null },
			NOW - HOUR,
		);

		const { sent, deps: d } = deps();
		expect(await runDailyReport(env.DB, NOW, d)).toEqual({ sent: 'weekly', problems: [] });
		expect(sent).toHaveLength(1);
		expect(sent[0].silent).toBe(true);
		expect(sent[0].html).toContain('#1 Calça de teste (Loja Exemplo): Pix de R$ 190,00 para R$ 170,00');
	});

	it('nos outros dias, sem problema, não manda nada', async () => {
		const { source } = await seed(env.DB);
		await saveCheckSuccess(env.DB, source.id, { state: STATE, nextCheckAt: TUESDAY + HOUR, sizeMissingSince: null }, TUESDAY - HOUR);

		const { sent, deps: d } = deps();
		expect(await runDailyReport(env.DB, TUESDAY, d)).toEqual({ sent: 'none', problems: [] });
		expect(sent).toEqual([]);
	});

	it('nos outros dias, com fonte parada, manda o aviso com som', async () => {
		// A fonte do seed vence em NOW e nunca foi checada: na terça, está um dia atrasada.
		await seed(env.DB);
		const { sent, deps: d } = deps();
		const report = await runDailyReport(env.DB, TUESDAY, d);
		expect(report).toMatchObject({ sent: 'health', problems: [{ kind: 'stale', lastCheckedAt: null }] });
		expect(sent).toHaveLength(1);
		expect(sent[0].silent).toBeUndefined();
		expect(sent[0].html).toContain('<b>Robô com problema</b>');
	});

	it('webhook que não responde vira problema', async () => {
		const { sent, deps: d } = deps({
			webhookInfo: async () => {
				throw new Error('o Telegram não respondeu em 10000 ms');
			},
		});
		expect(await runDailyReport(env.DB, TUESDAY, d)).toEqual({
			sent: 'health',
			problems: [{ kind: 'webhook_unknown', error: 'o Telegram não respondeu em 10000 ms' }],
		});
		expect(sent).toHaveLength(1);
	});

	it('mensagem que não sai fica no relatório, sem lançar', async () => {
		const { deps: d } = deps({
			notify: async () => {
				throw new Error('falha de rede ao falar com o Telegram');
			},
		});
		expect(await runDailyReport(env.DB, NOW, d)).toEqual({
			sent: 'none',
			problems: [],
			error: 'falha de rede ao falar com o Telegram',
			unsent: 'weekly',
		});
	});

	it('`weekly` força o resumo fora da segunda', async () => {
		const { sent, deps: d } = deps();
		expect(await runDailyReport(env.DB, TUESDAY, d, { weekly: true })).toMatchObject({ sent: 'weekly' });
		expect(sent[0].html).toContain('<b>Resumo da semana</b>');
	});
});

describe('getSnapshotsAt', () => {
	it('pega o último registro até o instante ou, na fonte nova, o primeiro depois', async () => {
		const { source } = await seed(env.DB);
		const at = async (checkedAt: number, priceCents: number) =>
			insertSnapshot(env.DB, { sourceId: source.id, checkedAt, ...STATE, priceCents, sizes: [] });
		await at(NOW - 9 * DAY, 1000);
		await at(NOW - 8 * DAY, 2000);
		await at(NOW - 2 * DAY, 3000);

		expect((await getSnapshotsAt(env.DB, [source.id], NOW - 7 * DAY)).get(source.id)).toMatchObject({ priceCents: 2000 });
		expect((await getSnapshotsAt(env.DB, [source.id], NOW - 10 * DAY)).get(source.id)).toMatchObject({ priceCents: 1000 });
		expect(await getSnapshotsAt(env.DB, [], NOW)).toEqual(new Map());
		expect(await getSnapshotsAt(env.DB, [999], NOW)).toEqual(new Map());
	});
});
