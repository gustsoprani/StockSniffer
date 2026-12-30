import { env } from 'cloudflare:workers';
import { type MockInstance, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HealthProblem } from '../../src/report/health';
import { heartbeatFailures, isHeartbeatMinute, sendHeartbeat } from '../../src/report/heartbeat';
import { NOW, seed } from '../db/helpers';
import { HOUR, MINUTE } from './helpers';

// Domínio reservado (RFC 2606): se o fetch falso falhar, a chamada não chega a lugar nenhum.
const WATCHER = 'https://vigia.example/uuid-de-teste';

let fetchSpy: MockInstance<typeof fetch>;
let errorLog: MockInstance<typeof console.error>;

beforeEach(() => {
	fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('OK'));
	vi.spyOn(console, 'warn').mockImplementation(() => {});
	errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
	vi.restoreAllMocks();
});

/** A conferência anterior não tinha falha, ou já tinha. */
const FIRST = { failedBefore: false, telegramDown: false, dailyStuck: false };
const AGAIN = { ...FIRST, failedBefore: true };

const watched = { DB: env.DB, HEALTHCHECK_URL: WATCHER };

/** Endereço e corpo de cada chamada ao vigia. */
function pings() {
	return fetchSpy.mock.calls.map(([input, init]) => ({ url: String(input), body: init?.body }));
}

describe('isHeartbeatMinute', () => {
	it('de 10 em 10 minutos, com o Cron atrasando alguns segundos', () => {
		expect([0, 10, 50].map((m) => isHeartbeatMinute(NOW + m * MINUTE + 4000))).toEqual([true, true, true]);
		expect([1, 9, 59].map((m) => isHeartbeatMinute(NOW + m * MINUTE))).toEqual([false, false, false]);
	});
});

describe('heartbeatFailures', () => {
	const product = { id: 1, name: 'Calça secreta' };

	it('conta por tipo, sem o nome da loja nem da peça', () => {
		const problems: HealthProblem[] = [
			{ kind: 'stale', product, storeName: 'Loja secreta', lastCheckedAt: null },
			{ kind: 'stale', product, storeName: 'Loja secreta', lastCheckedAt: NOW },
			{ kind: 'store_overdue', storeName: 'Loja secreta', dueAt: NOW },
			{ kind: 'undelivered', product, storeName: 'Loja secreta', attempts: 5 },
			{ kind: 'source_error', product, storeName: 'Loja secreta', failCount: 3 },
			{ kind: 'store_error', storeName: 'Loja secreta', errorStreak: 3 },
		];
		const failures = heartbeatFailures(problems);
		expect(failures).toEqual([
			'link sem checagem: 2',
			'loja fechada sem visita: 1',
			'link com alerta que não saiu: 1',
			'link com erro do robô: 1',
			'loja com erro do robô: 1',
		]);
		expect(failures.join()).not.toMatch(/secreta/);
	});

	it('loja que o robô não consegue ler não é defeito do robô', () => {
		expect(
			heartbeatFailures([
				{ kind: 'store_unread', storeName: 'Loja A', lastReadAt: NOW, blocked: true, closed: false },
				{ kind: 'closure_unconfirmed', product, storeName: 'Loja A' },
				{ kind: 'alert_waiting', product, storeName: 'Loja A', alert: { types: ['restock'], since: NOW }, reason: 'closed' },
				{ kind: 'alert_lost', product, storeName: 'Loja A', sourceId: 1, alert: { types: ['restock'], since: NOW } },
			]),
		).toEqual([]);
	});
});

describe('sendHeartbeat', () => {
	it('sem o endereço do vigia, não chama nada', async () => {
		expect(await sendHeartbeat({ DB: env.DB }, NOW, FIRST)).toBe(false);
		expect(fetchSpy).not.toHaveBeenCalled();
	});

	it('em dia: chama o endereço do vigia', async () => {
		await seed(env.DB);
		expect(await sendHeartbeat(watched, NOW, FIRST)).toBe(false);
		expect(pings()).toEqual([{ url: WATCHER, body: 'em dia' }]);
	});

	it('link vencido há mais de 1 h: a falha só vai para o vigia na segunda conferência seguida', async () => {
		// A fonte do seed vence em NOW e nunca é checada aqui.
		await seed(env.DB);
		const late = NOW + 2 * HOUR;
		expect(await sendHeartbeat(watched, late, FIRST)).toBe(true);
		expect(await sendHeartbeat(watched, late + 10 * MINUTE, AGAIN)).toBe(true);
		expect(pings()).toEqual([
			{ url: WATCHER, body: 'link sem checagem: 1' },
			{ url: `${WATCHER}/fail`, body: 'link sem checagem: 1' },
		]);
	});

	it('loja bloqueando o robô não vira falha, mesmo com o link vencido', async () => {
		const { store } = await seed(env.DB);
		const late = NOW + 5 * HOUR;
		await env.DB.prepare('UPDATE stores SET block_streak = 3, blocked_until = ? WHERE id = ?')
			.bind(late + HOUR, store.id)
			.run();
		expect(await sendHeartbeat(watched, late, AGAIN)).toBe(false);
		expect(pings()).toEqual([{ url: WATCHER, body: 'em dia' }]);
	});

	it('alerta que não sai em 5 tentativas vira falha', async () => {
		const { source } = await seed(env.DB);
		await env.DB.prepare('UPDATE sources SET notify_attempts = 5, last_checked_at = ? WHERE id = ?').bind(NOW, source.id).run();
		await sendHeartbeat(watched, NOW, AGAIN);
		expect(pings()).toEqual([{ url: `${WATCHER}/fail`, body: 'link com alerta que não saiu: 1' }]);
	});

	it('Telegram sem aceitar mensagem vira falha na segunda conferência seguida', async () => {
		await seed(env.DB);
		expect(await sendHeartbeat(watched, NOW, { ...FIRST, telegramDown: true })).toBe(true);
		expect(await sendHeartbeat(watched, NOW, { ...AGAIN, telegramDown: true })).toBe(true);
		const body = 'o Telegram não aceitou a última mensagem';
		expect(pings()).toEqual([
			{ url: WATCHER, body },
			{ url: `${WATCHER}/fail`, body },
		]);
	});

	it('conferência diária que já falhou mais de uma vez vira falha', async () => {
		await seed(env.DB);
		await sendHeartbeat(watched, NOW, { ...AGAIN, dailyStuck: true });
		expect(pings()).toEqual([{ url: `${WATCHER}/fail`, body: 'a conferência diária não saiu' }]);
	});

	it.each([
		['endereço que não existe', async () => new Response('OK (not found)'), 'o vigia respondeu 200: OK (not found)'],
		['vigia com erro', async () => new Response('erro', { status: 500 }), 'o vigia respondeu 500: erro'],
		[
			'sem rede',
			async () => {
				throw new TypeError(`não abriu ${WATCHER}`);
			},
			'falha de rede ao chamar o vigia',
		],
	])('%s: vai para o log de erro, sem lançar nem mostrar o endereço', async (_, reply, message) => {
		fetchSpy.mockImplementation(reply);
		expect(await sendHeartbeat(watched, NOW, FIRST)).toBe(false);
		expect(errorLog).toHaveBeenCalledExactlyOnceWith({ message: 'sinal de vida', error: message });
		expect(JSON.stringify(errorLog.mock.calls)).not.toContain('uuid-de-teste');
	});
});
