import { env } from 'cloudflare:workers';
import { type MockInstance, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { checkSource } from '../../src/check/check-source';
import { checkStore } from '../../src/check/check-store';
import type { CheckDeps } from '../../src/check/deps';
import { listProducts } from '../../src/db/products';
import { getSource, listSourcesWithStore } from '../../src/db/sources';
import { closeStore, confirmStoreOpen, getStore } from '../../src/db/stores';
import type { PageFetcher } from '../../src/fetcher';
import { assessChecks } from '../../src/report/health';
import { heartbeatFailures } from '../../src/report/heartbeat';
import { runDueChecks } from '../../src/scheduler/run';
import type { TelegramMessage } from '../../src/telegram/client';
import { NOW, brokenDb, seed } from '../db/helpers';
import partial from '../fixtures/uoou-produto-parcial.html?raw';
import { homeHtml } from './home-html';

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const HOME = 'https://www.loja-exemplo.com.br/';

let errorLog: MockInstance<typeof console.error>;

beforeEach(() => {
	errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
	vi.restoreAllMocks();
});

const respond = (url: string, html: string, finalUrl = url) => ({ requestedUrl: url, finalUrl, status: 200, headers: new Headers(), html });
const productPage: PageFetcher = async (url) => respond(url, partial);
const down: PageFetcher = async (url) => ({ ...respond(url, ''), status: 503 });
const bug: PageFetcher = async () => {
	throw new TypeError('bug de teste');
};

function deps(fetcher: PageFetcher) {
	const sent: TelegramMessage[] = [];
	const notify = async (message: TelegramMessage) => void sent.push(message);
	return { sent, deps: { fetcher, random: () => 0.5, notify } satisfies CheckDeps };
}

/** O que o sinal de vida contaria ao vigia. */
async function failures(now: number): Promise<string[]> {
	const [products, sources] = await Promise.all([listProducts(env.DB), listSourcesWithStore(env.DB)]);
	return heartbeatFailures(assessChecks({ products, sources }, now));
}

describe('erro do robô na visita à peça', () => {
	it('sobe para quem pediu, volta em 5 min e depois espera como as outras falhas; na 3ª, avisa e conta ao vigia', async () => {
		const { source } = await seed(env.DB);
		const d = deps(bug);
		const waits = [5, 30, 60];
		let at = NOW;
		for (const [i, wait] of waits.entries()) {
			expect(d.sent).toEqual([]);
			expect(await failures(at)).toEqual([]);
			await expect(checkSource(env.DB, source.id, at, d.deps)).rejects.toThrow('bug de teste');
			expect(await getSource(env.DB, source.id)).toMatchObject({
				lastOutcome: 'robot_error',
				lastError: { message: 'bug de teste' },
				failCount: i + 1,
				lastCheckedAt: at,
				nextCheckAt: at + wait * MINUTE,
			});
			at += wait * MINUTE;
		}
		expect(d.sent).toHaveLength(1);
		expect(d.sent[0].html).toContain('3 falhas seguidas. O robô deu erro ao tratar a leitura. O motivo está no log.');
		expect(await failures(at)).toEqual(['link com erro do robô: 1']);
		expect(errorLog).toHaveBeenLastCalledWith(
			expect.objectContaining({
				message: 'erro do robô',
				sourceId: source.id,
				failCount: 3,
				error: 'bug de teste',
				stack: expect.stringContaining('robot-error.spec'),
				alerts: { types: ['source_failing'] },
			}),
		);
	});

	it('uma leitura boa zera a contagem', async () => {
		const { source } = await seed(env.DB);
		await expect(checkSource(env.DB, source.id, NOW, deps(bug).deps)).rejects.toThrow();
		await checkSource(env.DB, source.id, NOW + 5 * MINUTE, deps(productPage).deps);
		expect(await getSource(env.DB, source.id)).toMatchObject({ lastOutcome: 'ok', failCount: 0, lastError: null });
	});

	it('soma com as falhas da página que vieram antes', async () => {
		const { source } = await seed(env.DB);
		for (const hour of [0, 1]) await checkSource(env.DB, source.id, NOW + hour * HOUR, deps(down).deps);
		const d = deps(bug);
		await expect(checkSource(env.DB, source.id, NOW + 2 * HOUR, d.deps)).rejects.toThrow();
		expect(await getSource(env.DB, source.id)).toMatchObject({ failCount: 3 });
		expect(d.sent).toHaveLength(1);
	});

	it('o erro que vem depois de a leitura já estar gravada também conta: 1, 2, 3', async () => {
		const { source } = await seed(env.DB);
		// O preço-alvo atingido abre um alerta depois da gravação, e é aí que o banco falha.
		await env.DB.prepare('UPDATE products SET target_price_cents = 30000').run();
		const db = brokenDb(env.DB, (sql) => sql.includes('INSERT INTO alerts'));
		for (const count of [1, 2, 3]) {
			await expect(checkSource(db, source.id, NOW + count * HOUR, deps(productPage).deps)).rejects.toThrow('D1 fora do ar');
			expect(await getSource(env.DB, source.id)).toMatchObject({ lastOutcome: 'robot_error', failCount: count, priceCents: 20000 });
		}
		expect(await failures(NOW + 3 * HOUR)).toEqual(['link com erro do robô: 1']);
	});

	it('se nem o registro der certo, quem sobe é o erro original', async () => {
		const { source } = await seed(env.DB);
		const db = brokenDb(env.DB, (sql) => sql.includes('UPDATE sources'));
		await expect(checkSource(db, source.id, NOW, deps(bug).deps)).rejects.toThrow('bug de teste');
		expect(errorLog.mock.calls.map(([line]) => [line.message, line.error])).toEqual([
			['erro do robô', 'bug de teste'],
			['o erro do robô não foi registrado', 'D1 fora do ar'],
		]);
	});
});

describe('erro do robô na visita à loja', () => {
	const redirected: PageFetcher = async (url) => respond(url, '<title>Em breve</title>', `${HOME}em-breve`);
	/** A home lança erro, e a peça redireciona. */
	const homeBug: PageFetcher = async (url) => (url === HOME ? bug(url) : redirected(url));

	/** Loja já conhecida, com a home e uma leitura recentes. */
	async function seedOpen() {
		const seeded = await seed(env.DB);
		await env.DB.prepare('UPDATE stores SET last_read_at = ?').bind(NOW).run();
		await confirmStoreOpen(env.DB, seeded.store.id, { finalUrl: HOME, title: 'Loja Exemplo', linkCount: 40 }, NOW - HOUR);
		return seeded;
	}

	/** O Cron de minuto em minuto. Devolve os erros e quando o vigia recebeu a falha, na segunda conferência seguida que a achou. */
	async function cron(minutes: number, d: CheckDeps, db: D1Database = env.DB) {
		let errors = 0;
		let reportedAt: number | null = null;
		let failedBefore = false;
		for (let minute = 0; minute <= minutes && reportedAt === null; minute++) {
			const at = NOW + minute * MINUTE;
			const report = await runDueChecks(env.DB, at, {
				source: (id) => checkSource(db, id, at, d),
				store: (id) => checkStore(db, id, at, d),
			});
			errors += report.errors.length;
			if (minute % 10 !== 0) continue;
			const failed = (await failures(at)).includes('loja com erro do robô: 1');
			if (failed && failedBefore) reportedAt = minute;
			failedBefore = failed;
		}
		return { errors, reportedAt };
	}

	it('loja fechando: 5 min, depois 15 min, e o vigia recebe a falha em 40 min', async () => {
		await seedOpen();
		expect(await cron(60, deps(homeBug).deps)).toEqual({ errors: 4, reportedAt: 40 });
	});

	it('loja já fechada: o vigia recebe a falha em 30 min', async () => {
		const { store } = await seedOpen();
		await closeStore(env.DB, store.id, { closedUrl: `${HOME}em-breve`, nextCheckAt: NOW }, NOW);
		expect(await cron(60, deps(bug).deps)).toMatchObject({ reportedAt: 30 });
	});

	it('a loja fecha e o erro vem no aviso disso: também conta', async () => {
		await seedOpen();
		// O fechamento já está gravado quando o robô vai ver se o aviso dele está ativo.
		const db = brokenDb(env.DB, (sql) => sql.startsWith('SELECT type FROM alerts'));
		const d = deps(redirected);
		expect(await cron(90, d.deps, db)).toMatchObject({ reportedAt: 50 });
		expect((await listSourcesWithStore(env.DB))[0].store.status).toBe('closed');
	});

	it.each(['fechando', 'reabrindo'])('erro passageiro com a loja %s: ela muda 5 min depois, e a contagem zera', async (moment) => {
		const { store } = await seedOpen();
		const closing = moment === 'fechando';
		if (!closing) await closeStore(env.DB, store.id, { closedUrl: `${HOME}em-breve`, nextCheckAt: NOW }, NOW);
		await env.DB.prepare("UPDATE sources SET last_outcome = 'store_closed', last_checked_at = ?, next_check_at = ?")
			.bind(NOW, NOW + 15 * MINUTE)
			.run();
		await env.DB.prepare('UPDATE stores SET next_check_at = ?').bind(NOW).run();
		const after: PageFetcher = closing ? redirected : async (url) => respond(url, homeHtml(40));
		let failed = false;
		const once: PageFetcher = async (url) => {
			if (failed) return after(url);
			failed = true;
			return bug(url);
		};
		expect(await cron(4, deps(once).deps)).toMatchObject({ errors: 1 });
		expect(await getStore(env.DB, store.id)).toMatchObject({ errorStreak: 1, nextCheckAt: NOW + 5 * MINUTE, lastCheckedAt: NOW });
		await checkStore(env.DB, store.id, NOW + 5 * MINUTE, deps(once).deps);
		expect(await getStore(env.DB, store.id)).toMatchObject({ errorStreak: 0, status: closing ? 'closed' : 'open' });
	});

	it('sobe para quem pediu e vai para o log, com a contagem', async () => {
		const { store } = await seedOpen();
		await expect(checkStore(env.DB, store.id, NOW, deps(bug).deps)).rejects.toThrow('bug de teste');
		// Sem reserva para manter, a visita fora do Cron marca a próxima para 15 min depois.
		expect(await getStore(env.DB, store.id)).toMatchObject({ errorStreak: 1, nextCheckAt: NOW + 15 * MINUTE });
		expect(errorLog).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({ message: 'erro do robô', storeId: store.id, errorStreak: 1, error: 'bug de teste' }),
		);
	});
});
