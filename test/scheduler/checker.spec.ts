import { createScheduledController, runInDurableObject } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { type MockInstance, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DAILY_CRON } from '../../src/config';
import { createProduct } from '../../src/db/products';
import { createSource, getSource } from '../../src/db/sources';
import { createStore } from '../../src/db/stores';
import type { Source } from '../../src/db/types';
import worker from '../../src/index';
import { Checker, getChecker } from '../../src/scheduler/checker';
import { NOW } from '../db/helpers';
import { HOUR, MINUTE } from '../report/helpers';
import { messageUpdate } from '../telegram/helpers';
import parcial from '../fixtures/uoou-produto-parcial.html?raw';

// Domínio reservado (RFC 2606): se o fetch falso falhar, a busca não chega a loja nenhuma.
const URL_PRODUTO = 'https://loja.example/produto/calca';

let source: Source;
let fetchSpy: MockInstance<typeof fetch>;

beforeEach(async () => {
	// O Durable Object roda no mesmo isolate dos testes, então ele também usa este fetch.
	fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(parcial, { status: 200 }));
	const store = await createStore(env.DB, { domain: 'loja.example', adapterId: 'uoou', name: 'Loja' }, NOW);
	const product = await createProduct(env.DB, { name: 'Calça', desiredSize: '42' }, NOW);
	source = await createSource(env.DB, { productId: product.id, storeId: store.id, url: URL_PRODUTO, sizeLabel: '42' }, NOW);
});

afterEach(() => {
	vi.restoreAllMocks();
});

describe('Checker (Durable Object)', () => {
	it('checkOne checa a fonte, devolve o resultado e registra no log quem pediu', async () => {
		const log = vi.spyOn(console, 'log').mockImplementation(() => {});
		const report = await getChecker(env).checkOne(source.id, NOW, 'bot');
		expect(report).toMatchObject({ sourceId: source.id, outcome: 'ok', state: { priceCents: 20000 } });
		expect(fetchSpy).toHaveBeenCalledOnce();
		expect(log).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({ message: 'checagem', origin: 'bot', sourceId: source.id, outcome: 'ok' }),
		);
	});

	it('o alerta que sai pelo Checar também vai para o log, com a origem', async () => {
		await env.DB.prepare('UPDATE products SET target_price_cents = 30000').run();
		fetchSpy.mockImplementation(async (input) =>
			String(input instanceof Request ? input.url : input).startsWith('https://api.telegram.org/')
				? Response.json({ ok: true, result: {} })
				: new Response(parcial),
		);
		const log = vi.spyOn(console, 'log').mockImplementation(() => {});
		await getChecker(env).checkOne(source.id, NOW, 'bot');
		expect(log).toHaveBeenCalledWith(
			expect.objectContaining({ message: 'alerta', origin: 'bot', sourceId: source.id, types: ['target_price'] }),
		);
	});

	it('checkStoreOne registra a visita à home no log', async () => {
		const log = vi.spyOn(console, 'log').mockImplementation(() => {});
		await getChecker(env).checkStoreOne(source.storeId, NOW, 'dev');
		expect(log).toHaveBeenCalledWith(expect.objectContaining({ message: 'loja', origin: 'dev', storeId: source.storeId }));
	});

	it('runDue registra cada checagem no log', async () => {
		const log = vi.spyOn(console, 'log').mockImplementation(() => {});
		await getChecker(env).runDue(NOW);
		expect(log).toHaveBeenCalledWith(
			expect.objectContaining({
				message: 'checagem',
				origin: 'cron',
				sourceId: source.id,
				outcome: 'ok',
				nextCheckInMin: expect.any(Number),
			}),
		);
	});

	it('os alertas saem pelo Telegram com os secrets do Worker; o envio que falha vai para o log de erro', async () => {
		// Preço-alvo acima do preço: avisa já na primeira checagem.
		await env.DB.prepare('UPDATE products SET target_price_cents = 30000').run();
		const error = vi.spyOn(console, 'error').mockImplementation(() => {});
		vi.spyOn(console, 'log').mockImplementation(() => {});
		await getChecker(env).runDue(NOW);

		// Os testes usam um token falso (vitest.config.mts), e o fetch falso devolve HTML em vez do JSON do Telegram.
		// A fixture tem foto, então o alerta sai pelo sendPhoto.
		expect(fetchSpy).toHaveBeenCalledWith('https://api.telegram.org/bottelegram-token-de-teste/sendPhoto', expect.anything());
		expect(error).toHaveBeenCalledWith(
			expect.objectContaining({
				message: 'alerta',
				sourceId: source.id,
				types: ['target_price'],
				error: expect.stringContaining('recusou'),
			}),
		);
	});

	it('preview lê a página com o módulo da loja e não grava nada', async () => {
		const url = 'https://www.loja-uoou.com.br/produto/calca';
		expect(await getChecker(env).preview(url, 'uoou')).toMatchObject({
			outcome: 'ok',
			adapterId: 'uoou',
			snapshot: { title: 'PRODUTO DE TESTE', priceCents: 20000 },
			siteName: null,
		});
		// Sem o módulo, a página diz a plataforma.
		expect(await getChecker(env).preview('https://loja-nova.example/produto/calca')).toMatchObject({ outcome: 'ok', adapterId: 'uoou' });
		expect(fetchSpy).toHaveBeenCalledTimes(2);
		expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM sources').first('n')).toBe(1);
	});

	it('runDue dá o sinal de vida só nos minutos múltiplos de 10, e a falha espera a segunda conferência', async () => {
		const watcher = 'https://vigia.example/uuid-de-teste';
		const watchedEnv = { ...env, HEALTHCHECK_URL: watcher };
		fetchSpy.mockImplementation(async (input) => new Response(String(input).startsWith(watcher) ? 'OK' : parcial));
		vi.spyOn(console, 'log').mockImplementation(() => {});
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		// O alerta preso não se resolve com a checagem, então a falha continua lá nas conferências seguintes.
		await env.DB.prepare('UPDATE sources SET notify_attempts = 5, next_check_at = ?')
			.bind(NOW + 9 * HOUR)
			.run();

		// Uma instância nova por minuto, como em produção: entre um Cron e outro, o objeto sai da memória.
		await runInDurableObject(getChecker(env), async (_, state) => {
			for (let minute = 0; minute <= 20; minute++) {
				await new Checker(state, watchedEnv).runDue(NOW + minute * MINUTE);
			}
		});

		expect(fetchSpy.mock.calls.map(([input]) => String(input))).toEqual([watcher, `${watcher}/fail`, `${watcher}/fail`]);
	});

	it('Checar no meio da visita do Cron: uma busca, um alerta e um registro no histórico', async () => {
		await env.DB.prepare('UPDATE products SET target_price_cents = 30000').run();
		const page = Promise.withResolvers<void>();
		const visited: string[] = [];
		const messages: string[] = [];
		fetchSpy.mockImplementation(async (input) => {
			const url = String(input instanceof Request ? input.url : input);
			if (url.startsWith('https://api.telegram.org/')) {
				messages.push(url);
				return Response.json({ ok: true, result: {} });
			}
			visited.push(url);
			await page.promise;
			return new Response(parcial);
		});
		const log = vi.spyOn(console, 'log').mockImplementation(() => {});
		const checker = getChecker(env);

		const cron = checker.runDue(NOW);
		await vi.waitFor(() => expect(visited).toHaveLength(1));
		const tap = checker.checkOne(source.id, NOW + 1000, 'bot');
		await vi.waitFor(() => expect(log).toHaveBeenCalledWith({ message: 'visita aproveitada', origin: 'bot', sourceId: source.id }));
		page.resolve();

		const [run, report] = await Promise.all([cron, tap]);
		expect(report).toMatchObject({ sourceId: source.id, outcome: 'ok', alerts: { types: ['target_price'] } });
		expect(run.checked).toEqual([report]);
		expect(visited).toEqual([URL_PRODUTO]);
		expect(messages).toHaveLength(1);
		expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM snapshots').first('n')).toBe(1);
		expect(log.mock.calls.filter(([line]) => line.message === 'checagem')).toHaveLength(1);

		// Depois que a visita acaba, um novo toque visita a loja de novo.
		await checker.checkOne(source.id, NOW + MINUTE, 'bot');
		expect(visited).toHaveLength(2);
	});

	it('visitSettled espera a visita em andamento gravar', async () => {
		const page = Promise.withResolvers<void>();
		fetchSpy.mockImplementation(async () => {
			await page.promise;
			return new Response(parcial);
		});
		vi.spyOn(console, 'log').mockImplementation(() => {});
		const checker = getChecker(env);
		const visit = checker.checkOne(source.id, NOW, 'dev');
		await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalled());
		const settled = checker
			.visitSettled(source.id)
			.then(async () => env.DB.prepare('SELECT last_checked_at AS at FROM sources').first('at'));
		page.resolve();
		expect(await settled).toBe(NOW);
		await visit;
	});

	it('duas visitas à home da mesma loja ao mesmo tempo viram uma', async () => {
		vi.spyOn(console, 'log').mockImplementation(() => {});
		const checker = getChecker(env);
		const [a, b] = await Promise.all([
			checker.checkStoreOne(source.storeId, NOW, 'dev'),
			checker.checkStoreOne(source.storeId, NOW, 'dev'),
		]);
		expect(a).toEqual(b);
		expect(fetchSpy.mock.calls.filter(([input]) => new URL(String(input)).pathname === '/')).toHaveLength(1);
	});

	it('o comando do Telegram roda no Checker e responde no chat', async () => {
		const bodies: string[] = [];
		fetchSpy.mockImplementation(async (input, init) => {
			if (String(input).endsWith('/sendMessage')) bodies.push(String(init?.body));
			return Response.json({ ok: true, result: {} });
		});
		vi.spyOn(console, 'log').mockImplementation(() => {});
		const checker = getChecker(env);
		await checker.receiveUpdate(messageUpdate('/lista'), NOW);
		await checker.receiveUpdate(messageUpdate('/lista'), NOW);
		expect(bodies).toHaveLength(1);
		expect(bodies[0]).toContain('Calça');
	});

	it('runDue sem fonte vencida não checa nada', async () => {
		expect(await getChecker(env).runDue(NOW - 1)).toEqual({ stores: [], checked: [], errors: [] });
		expect(fetchSpy).not.toHaveBeenCalled();
	});
});

describe('scheduled', () => {
	it('o cron diário roda a tarefa diária e não checa lojas', async () => {
		fetchSpy.mockImplementation(async (input) => {
			const url = String(input instanceof Request ? input.url : input);
			if (url.endsWith('/getWebhookInfo'))
				return Response.json({ ok: true, result: { url: 'https://example.com/hook', pending_update_count: 0 } });
			return Response.json({ ok: true, result: {} });
		});
		const log = vi.spyOn(console, 'log').mockImplementation(() => {});
		vi.spyOn(console, 'error').mockImplementation(() => {});

		await worker.scheduled(createScheduledController({ scheduledTime: Date.now(), cron: DAILY_CRON }), env);

		const urls = fetchSpy.mock.calls.map(([input]) => String(input instanceof Request ? input.url : input));
		expect(urls.some((u) => u.endsWith('/getWebhookInfo'))).toBe(true);
		expect(urls).not.toContain(URL_PRODUTO);
		expect(log.mock.calls.map(([line]) => line)).toContainEqual(expect.objectContaining({ message: 'resumo' }));
	});

	it('o Cron roda uma execução do agendador no Checker', async () => {
		await worker.scheduled(createScheduledController({ scheduledTime: Date.now(), cron: '* * * * *' }), env);

		expect(fetchSpy).toHaveBeenCalledOnce();
		expect(await getSource(env.DB, source.id)).toMatchObject({ lastOutcome: 'ok', priceCents: 20000 });
	});
});
