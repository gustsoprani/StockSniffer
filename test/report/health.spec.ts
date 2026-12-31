import { describe, expect, it } from 'vitest';
import { type HealthInput, type WebhookStatus, assessHealth as assess } from '../../src/report/health';
import { NOW } from '../db/helpers';
import { DAY, HOUR, MINUTE, product, source } from './helpers';

const WEBHOOK_OK: WebhookStatus = {
	info: { url: 'https://example.com/hook', pendingUpdateCount: 0, lastErrorAt: null, lastErrorMessage: null },
};

/** Sem `failingSince`, nenhuma fonte tem alerta de falha ativo. */
function assessHealth(input: Omit<HealthInput, 'failingSince'> & Partial<HealthInput>, now: number) {
	return assess({ failingSince: new Map(), ...input }, now);
}

describe('assessHealth: fontes paradas', () => {
	it('fonte em dia não é problema', () => {
		expect(assessHealth({ products: [product()], sources: [source()], webhook: WEBHOOK_OK }, NOW)).toEqual([]);
	});

	it('fonte vencida há mais de 1 h: o agendador deixou de pegar', () => {
		const late = source({ nextCheckAt: NOW - 61 * MINUTE, lastCheckedAt: NOW - 2 * HOUR });
		expect(assessHealth({ products: [product()], sources: [late], webhook: WEBHOOK_OK }, NOW)).toEqual([
			{ kind: 'stale', product: { id: 1, name: 'Calça' }, storeName: 'Loja A', lastCheckedAt: NOW - 2 * HOUR },
		]);
	});

	it('fonte vencida há menos de 1 h ainda está na fila', () => {
		const queued = source({ nextCheckAt: NOW - 59 * MINUTE });
		expect(assessHealth({ products: [product()], sources: [queued], webhook: WEBHOOK_OK }, NOW)).toEqual([]);
	});

	it('sem checagem há mais de 12 h, mesmo com a próxima no futuro', () => {
		const stuck = source({ lastCheckedAt: NOW - 13 * HOUR, nextCheckAt: NOW + 2 * DAY });
		expect(assessHealth({ products: [product()], sources: [stuck], webhook: WEBHOOK_OK }, NOW)).toMatchObject([{ kind: 'stale' }]);
	});

	it('a maior espera de falha (6 h e a variação) não conta como parada', () => {
		const backoff = source({ lastCheckedAt: NOW - 5 * HOUR, nextCheckAt: NOW + 2 * HOUR, failCount: 6, lastOutcome: 'blocked' });
		expect(assessHealth({ products: [product()], sources: [backoff], webhook: WEBHOOK_OK }, NOW)).toEqual([]);
	});

	it('fonte nunca checada conta a partir do cadastro', () => {
		const fresh = source({ lastCheckedAt: null, createdAt: NOW - 30 * MINUTE, nextCheckAt: NOW - 30 * MINUTE });
		const forgotten = source({ id: 2, lastCheckedAt: null, createdAt: NOW - 2 * DAY, nextCheckAt: NOW - 2 * DAY });
		expect(assessHealth({ products: [product()], sources: [fresh, forgotten], webhook: WEBHOOK_OK }, NOW)).toEqual([
			{ kind: 'stale', product: { id: 1, name: 'Calça' }, storeName: 'Loja A', lastCheckedAt: null },
		]);
	});

	it('ignora o que o agendador não deve checar: produto pausado, fonte pausada e loja fechada', () => {
		const old = { nextCheckAt: NOW - 3 * DAY, lastCheckedAt: NOW - 3 * DAY };
		const sources = [
			source({ ...old, id: 1, productId: 1 }),
			source({ ...old, id: 2, productId: 2, active: false }),
			source({
				...old,
				id: 3,
				productId: 2,
				store: {
					id: 2,
					name: 'Loja B',
					domain: 'b.example',
					status: 'closed',
					statusSince: NOW - 3 * DAY,
					nextCheckAt: null,
					blockStreak: 0,
					blockedUntil: null,
					lastReadAt: null,
					lastCheckedAt: null,
					homeCheckedAt: null,
					errorStreak: 0,
				},
			}),
		];
		const products = [product({ id: 1, active: false }), product({ id: 2 })];
		expect(assessHealth({ products, sources, webhook: WEBHOOK_OK }, NOW)).toEqual([]);
	});
});

describe('assessHealth: loja bloqueando o robô', () => {
	it('fonte de loja em espera não conta como parada: a espera com variação passa da hora', () => {
		const blocked = {
			id: 1,
			name: 'Loja A',
			domain: 'a.example',
			status: 'open' as const,
			statusSince: NOW,
			nextCheckAt: null,
			blockStreak: 8,
			blockedUntil: NOW + HOUR,
			lastReadAt: null,
			lastCheckedAt: null,
			homeCheckedAt: null,
			errorStreak: 0,
		};
		const late = source({ nextCheckAt: NOW - 2 * HOUR, lastCheckedAt: NOW - 13 * HOUR, store: blocked });
		expect(assessHealth({ products: [product()], sources: [late], webhook: WEBHOOK_OK }, NOW)).toEqual([]);
	});
});

describe('assessHealth: loja sem leitura', () => {
	const store = (overrides: Partial<ReturnType<typeof source>['store']> = {}) => ({ ...source().store, ...overrides });

	it('loja sem leitura há mais de 12 h entra uma vez, mesmo com duas fontes', () => {
		const st = store({ blockStreak: 12, blockedUntil: NOW + HOUR, lastReadAt: NOW - 13 * HOUR });
		const sources = [source({ id: 1, store: st }), source({ id: 2, store: st })];
		expect(assessHealth({ products: [product()], sources, webhook: WEBHOOK_OK }, NOW)).toEqual([
			{ kind: 'store_unread', storeName: 'Loja A', lastReadAt: NOW - 13 * HOUR, blocked: true, closed: false },
		]);
	});

	it('leitura de menos de 12 h, ou ainda desconhecida, não é problema', () => {
		const recent = source({ store: store({ lastReadAt: NOW - 11 * HOUR }) });
		const unknown = source({ id: 2, store: store({ id: 2, lastReadAt: null }) });
		expect(assessHealth({ products: [product()], sources: [recent, unknown], webhook: WEBHOOK_OK }, NOW)).toEqual([]);
	});

	it('loja fechada também entra: sem ler a home, o robô não veria a reabertura', () => {
		const closed = source({ store: store({ status: 'closed', blockStreak: 9, lastReadAt: NOW - 25 * HOUR }) });
		expect(assessHealth({ products: [product()], sources: [closed], webhook: WEBHOOK_OK }, NOW)).toEqual([
			{ kind: 'store_unread', storeName: 'Loja A', lastReadAt: NOW - 25 * HOUR, blocked: true, closed: true },
		]);
	});

	it('ignora loja sem fonte monitorada', () => {
		const old = { lastReadAt: NOW - 3 * DAY };
		const sources = [
			source({ id: 1, active: false, store: store({ id: 1, ...old }) }),
			source({ id: 2, productId: 2, store: store({ id: 2, ...old }) }),
		];
		expect(assessHealth({ products: [product(), product({ id: 2, active: false })], sources, webhook: WEBHOOK_OK }, NOW)).toEqual([]);
	});
});

describe('assessHealth: loja fechada que ninguém visita', () => {
	const closed = (overrides: Partial<ReturnType<typeof source>['store']>) =>
		source({ store: { ...source().store, status: 'closed', ...overrides } });
	const assess = (...sources: ReturnType<typeof source>[]) => assessHealth({ products: [product()], sources, webhook: WEBHOOK_OK }, NOW);

	it('visita à home vencida há mais de 1 h: avisa uma vez por loja', () => {
		const late = { nextCheckAt: NOW - 61 * MINUTE };
		expect(assess(closed(late), { ...closed(late), id: 2 })).toEqual([
			{ kind: 'store_overdue', storeName: 'Loja A', dueAt: NOW - 61 * MINUTE },
		]);
		expect(assess(closed({ nextCheckAt: NOW - 59 * MINUTE }))).toEqual([]);
	});

	it('a que bloqueia o robô só vence no fim da espera', () => {
		const blocked = { nextCheckAt: NOW - 3 * HOUR, blockStreak: 4 };
		expect(assess(closed({ ...blocked, blockedUntil: NOW - 30 * MINUTE }))).toEqual([]);
		expect(assess(closed({ ...blocked, blockedUntil: NOW - 2 * HOUR }))).toMatchObject([{ kind: 'store_overdue', dueAt: NOW - 2 * HOUR }]);
	});

	it('loja aberta e loja sem fonte monitorada ficam de fora', () => {
		expect(assess(closed({ status: 'open', nextCheckAt: NOW - DAY }))).toEqual([]);
		expect(assess({ ...closed({ nextCheckAt: NOW - DAY }), active: false })).toEqual([]);
	});
});

describe('assessHealth: link que redireciona', () => {
	const redirecting = (store: Partial<ReturnType<typeof source>['store']>) =>
		source({ lastOutcome: 'store_closed', store: { ...source().store, ...store } });
	const assess = (s: ReturnType<typeof source>) => assessHealth({ products: [product()], sources: [s], webhook: WEBHOOK_OK }, NOW);

	it('a home foi visitada e não respondeu: avisa', () => {
		const problem = { kind: 'closure_unconfirmed', product: { id: 1, name: 'Calça' }, storeName: 'Loja A' };
		expect(assess(redirecting({ lastCheckedAt: NOW - 10 * MINUTE }))).toEqual([problem]);
		expect(assess(redirecting({ lastCheckedAt: NOW - 10 * MINUTE, homeCheckedAt: NOW - DAY }))).toEqual([problem]);
	});

	it('suspeita que ainda espera a visita à home: não avisa', () => {
		expect(assess(redirecting({}))).toEqual([]);
		expect(assess(redirecting({ lastCheckedAt: NOW - DAY, homeCheckedAt: NOW - DAY }))).toEqual([]);
	});

	it('loja já fechada tem alerta próprio, e link que voltou a responder não é problema', () => {
		expect(assess(redirecting({ status: 'closed', lastCheckedAt: NOW - 10 * MINUTE }))).toEqual([]);
		expect(assess(source({ store: { ...source().store, lastCheckedAt: NOW - 10 * MINUTE } }))).toEqual([]);
	});
});

describe('assessHealth: erro do próprio robô', () => {
	const about = { product: { id: 1, name: 'Calça' }, storeName: 'Loja A' };
	const store = (overrides: Partial<ReturnType<typeof source>['store']>) => ({ ...source().store, ...overrides });
	const assess = (...sources: ReturnType<typeof source>[]) => assessHealth({ products: [product()], sources, webhook: WEBHOOK_OK }, NOW);

	it('na peça: a partir de 3 falhas seguidas, se a última foi erro do robô', () => {
		expect(assess(source({ lastOutcome: 'robot_error', failCount: 3 }))).toEqual([{ kind: 'source_error', ...about, failCount: 3 }]);
		expect(assess(source({ lastOutcome: 'robot_error', failCount: 2 }))).toEqual([]);
	});

	it('na loja: a partir de 3 visitas seguidas, aberta ou fechada, uma vez por loja', () => {
		const problem = { kind: 'store_error', storeName: 'Loja A', errorStreak: 3 };
		expect(assess(source({ store: store({ errorStreak: 3 }) }), source({ id: 2, store: store({ errorStreak: 3 }) }))).toEqual([problem]);
		expect(assess(source({ store: store({ errorStreak: 3, status: 'closed', nextCheckAt: NOW }) }))).toEqual([problem]);
		expect(assess(source({ store: store({ errorStreak: 2 }) }))).toEqual([]);
		expect(assess(source({ active: false, store: store({ errorStreak: 3 }) }))).toEqual([]);
	});
});

describe('assessHealth: falha que continua um dia depois do alerta', () => {
	const failing = (overrides: Parameters<typeof source>[0] = {}) => source({ lastOutcome: 'module_broken', failCount: 6, ...overrides });
	const products = [product(), product({ id: 2, name: 'Camisa' }), product({ id: 3, name: 'Boné', active: false })];
	const assess = (sources: ReturnType<typeof source>[], failingSince: Array<[number, number]>) =>
		assessHealth({ products, sources, webhook: WEBHOOK_OK, failingSince: new Map(failingSince) }, NOW);
	const pants = { id: 1, name: 'Calça' };

	it('entra quando o alerta tem mais de 24 h', () => {
		expect(assess([failing()], [[1, NOW - DAY + 1]])).toEqual([]);
		expect(assess([failing()], [[1, NOW - DAY]])).toEqual([
			{ kind: 'still_failing', storeName: 'Loja A', products: [pants], since: NOW - DAY, outcomes: ['module_broken'] },
		]);
	});

	it('uma linha por loja: as peças sem repetir, o alerta mais antigo e cada motivo', () => {
		const sources = [
			failing(),
			failing({ id: 2 }),
			failing({ id: 3, productId: 2, lastOutcome: 'network_error' }),
			failing({ id: 4, productId: 3 }),
		];
		const since: Array<[number, number]> = [
			[1, NOW - 30 * HOUR],
			[2, NOW - 40 * HOUR],
			[3, NOW - 26 * HOUR],
			[4, NOW - 90 * HOUR],
		];
		expect(assess(sources, since)).toEqual([
			{
				kind: 'still_failing',
				storeName: 'Loja A',
				products: [pants, { id: 2, name: 'Camisa' }],
				since: NOW - 40 * HOUR,
				outcomes: ['module_broken', 'network_error'],
			},
		]);
	});

	it('sem alerta ativo, ninguém avisou: entra na hora, a partir da falha que devia ter avisado', () => {
		expect(assess([failing({ lastOutcome: 'unknown_page', failCount: 3 })], [])).toMatchObject([
			{ kind: 'still_failing', since: null, outcomes: ['unknown_page'] },
		]);
		expect(assess([failing({ failCount: 2 })], [])).toEqual([]);
	});

	it('fica fora: produto fora do ar, loja fechada, loja bloqueando e loja que já tem a linha de sem leitura', () => {
		const old: Array<[number, number]> = [[1, NOW - 3 * DAY]];
		const store = (overrides: Partial<ReturnType<typeof source>['store']>) => ({ ...source().store, ...overrides });
		expect(assess([failing({ lastOutcome: 'product_removed' })], old)).toEqual([]);
		expect(assess([failing({ store: store({ status: 'closed', nextCheckAt: NOW }) })], old)).toEqual([]);
		expect(assess([failing({ store: store({ blockStreak: 1, blockedUntil: NOW + HOUR }) })], old)).toEqual([]);
		const unread = failing({ lastOutcome: 'network_error', store: store({ lastReadAt: NOW - 13 * HOUR }) });
		expect(assess([unread], old).map((p) => p.kind)).toEqual(['store_unread']);
	});
});

describe('assessHealth: alerta que não sai', () => {
	it('alerta que falhou em 5 checagens seguidas ou mais', () => {
		const stuck = source({ notifyAttempts: 5 });
		expect(assessHealth({ products: [product()], sources: [stuck], webhook: WEBHOOK_OK }, NOW)).toEqual([
			{ kind: 'undelivered', product: { id: 1, name: 'Calça' }, storeName: 'Loja A', attempts: 5 },
		]);
	});

	it('menos de 5 falhas ainda está nas tentativas rápidas', () => {
		const retrying = source({ notifyAttempts: 4 });
		expect(assessHealth({ products: [product()], sources: [retrying], webhook: WEBHOOK_OK }, NOW)).toEqual([]);
	});

	it('ignora fonte pausada e produto pausado', () => {
		const sources = [source({ id: 1, productId: 1, notifyAttempts: 9 }), source({ id: 2, productId: 2, active: false, notifyAttempts: 9 })];
		const products = [product({ id: 1, active: false }), product({ id: 2 })];
		expect(assessHealth({ products, sources, webhook: WEBHOOK_OK }, NOW)).toEqual([]);
	});
});

describe('assessHealth: alerta preso ou perdido', () => {
	const held = { types: ['restock' as const], since: NOW - 3 * HOUR };
	const about = { product: { id: 1, name: 'Calça' }, storeName: 'Loja A' };
	const assess = (s: ReturnType<typeof source>, active = true) =>
		assessHealth({ products: [product({ active })], sources: [s], webhook: WEBHOOK_OK }, NOW);
	const store = (overrides: Partial<ReturnType<typeof source>['store']>) => ({ ...source().store, ...overrides });

	it('sem checagem que tente de novo, basta uma falha: loja fechada, loja bloqueando ou página com falha', () => {
		const stuck = { notifyAttempts: 1, pendingAlert: held };
		const waiting = { kind: 'alert_waiting', ...about, alert: held };
		expect(assess(source({ ...stuck, store: store({ status: 'closed', nextCheckAt: NOW }) }))).toEqual([{ ...waiting, reason: 'closed' }]);
		expect(assess(source({ ...stuck, store: store({ blockStreak: 2 }) }))).toEqual([{ ...waiting, reason: 'blocked' }]);
		expect(assess(source({ ...stuck, lastOutcome: 'product_removed' }))).toEqual([{ ...waiting, reason: 'failing' }]);
	});

	it('com a loja aberta e a página lida, o agendador ainda está tentando', () => {
		expect(assess(source({ notifyAttempts: 1, pendingAlert: held }))).toEqual([]);
	});

	it('na loja fechada, 5 falhas não contam como defeito do robô', () => {
		const closed = source({ notifyAttempts: 9, pendingAlert: held, store: store({ status: 'closed', nextCheckAt: NOW }) });
		expect(assess(closed).map((p) => p.kind)).toEqual(['alert_waiting']);
	});

	it('o perdido entra com a loja aberta ou fechada, e não com o produto pausado', () => {
		const lost = { kind: 'alert_lost', ...about, sourceId: 1, alert: held };
		expect(assess(source({ lostAlert: held }))).toEqual([lost]);
		expect(assess(source({ lostAlert: held, store: store({ status: 'closed', nextCheckAt: NOW }) }))).toEqual([lost]);
		expect(assess(source({ lostAlert: held }), false)).toEqual([]);
	});
});

describe('assessHealth: webhook', () => {
	const healthy = { products: [product()], sources: [source()] };

	it('sem webhook configurado', () => {
		const webhook: WebhookStatus = { info: { url: '', pendingUpdateCount: 0, lastErrorAt: null, lastErrorMessage: null } };
		expect(assessHealth({ ...healthy, webhook }, NOW)).toEqual([{ kind: 'webhook_missing' }]);
	});

	it('erro de entrega nas últimas 24 h', () => {
		const webhook: WebhookStatus = {
			info: {
				url: 'https://example.com/hook',
				pendingUpdateCount: 3,
				lastErrorAt: NOW - 2 * HOUR,
				lastErrorMessage: 'Wrong response from the webhook: 500',
			},
		};
		expect(assessHealth({ ...healthy, webhook }, NOW)).toEqual([
			{ kind: 'webhook_error', message: 'Wrong response from the webhook: 500', at: NOW - 2 * HOUR, pendingUpdateCount: 3 },
		]);
	});

	it('erro de entrega mais velho que 24 h já passou', () => {
		const webhook: WebhookStatus = {
			info: { url: 'https://example.com/hook', pendingUpdateCount: 0, lastErrorAt: NOW - 25 * HOUR, lastErrorMessage: 'timeout' },
		};
		expect(assessHealth({ ...healthy, webhook }, NOW)).toEqual([]);
	});

	it('não deu para consultar o webhook', () => {
		expect(assessHealth({ ...healthy, webhook: { error: 'falha de rede ao falar com o Telegram' } }, NOW)).toEqual([
			{ kind: 'webhook_unknown', error: 'falha de rede ao falar com o Telegram' },
		]);
	});
});
